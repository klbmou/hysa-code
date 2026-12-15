import type { Response } from 'express';
import { loadConfig, PROVIDER_DEFAULTS } from '../../config/keys.js';
import type { HysaConfig } from '../../config/keys.js';
import { getPersona } from '../../personas/registry.js';
import type { Persona, PersonaErrorCode } from '../../personas/types.js';
import {
  sanitizeReply,
  friendlyErrorMessage,
  categorizePersonaFailure,
  detectLeaks,
  stripStockOpeners,
  DEFAULT_STOCK_OPENERS,
} from '../../personas/guard.js';
import { createClient } from '../../ai/client.js';
import type { AIClient } from '../../ai/types.js';
import type { Message, StreamEvent } from '../../ai/types.js';
import { detectSecrets } from '../../utils/secrets.js';
import { randomUUID } from 'node:crypto';

export interface NaghamRequestBody {
  messages?: { role: string; content: string }[];
  message?: string;
  userName?: string;
}

export interface NaghamReply {
  reply: string;
  errorCode?: string;
  status: number;
  requestId: string;
}

export function buildNaghamMessages(body: NaghamRequestBody): Message[] | null {
  if (Array.isArray(body.messages) && body.messages.length > 0) {
    const messages = body.messages
      .filter((m) => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
    return messages.length > 0 ? messages : null;
  }
  if (typeof body.message === 'string' && body.message.trim()) {
    return [{ role: 'user', content: body.message }];
  }
  return null;
}

async function resolveNaghamConfig(): Promise<HysaConfig> {
  const loaded = loadConfig();
  if (loaded) return loaded;
  const provider = 'ollama';
  return {
    currentProvider: provider,
    currentModel: PROVIDER_DEFAULTS[provider]?.model || 'llama3',
    apiKeys: {},
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
  } as HysaConfig;
}

export function withNaghamTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`NAGHAM_TIMEOUT after ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * One Nagham turn. Uses only the LLM client layer - no planner, tool plans,
 * project context, task classifier, YOLO or coding addenda.
 */
export async function generateNaghamReply(
  body: NaghamRequestBody,
  persona: Persona = getPersona('nagham'),
  release: () => void = () => {},
): Promise<NaghamReply> {
  const requestId = randomUUID().slice(0, 8);
  try {
    const messages = buildNaghamMessages(body);
    if (!messages) {
      return { reply: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic', requestId), errorCode: 'NAGHAM_BAD_REQUEST', status: 400, requestId };
    }

    const config = await resolveNaghamConfig();
    const client = createClient(config);
    const systemPrompt = persona.buildSystemPrompt({ userName: body.userName });
    const response = await withNaghamTimeout(
      client.sendMessage(messages, systemPrompt),
      persona.rateLimits.requestTimeoutMs,
    );

    if (detectSecrets(response.message).length > 0) {
      return { reply: friendlyErrorMessage('NAGHAM_INTERNAL', 'arabic', requestId), errorCode: 'NAGHAM_INTERNAL', status: 200, requestId };
    }

    const sanitized = sanitizeReply(response.message, { language: 'arabic', requestId });
    return { reply: sanitized.text, status: 200, requestId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = categorizePersonaFailure(message);
    const status = code === 'NAGHAM_TIMEOUT' ? 504 : code === 'NAGHAM_RATE_LIMITED' ? 429 : code === 'NAGHAM_UNAUTHORIZED' ? 401 : 503;
    return { reply: friendlyErrorMessage(code, 'arabic', requestId), errorCode: code, status, requestId };
  } finally {
    release();
  }
}

function sse(res: Response, event: string, data: unknown): void {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // client disconnected
  }
}

/**
 * Streaming Nagham turn. Never streams a partial raw error: leaks are dropped
 * and errors become a safe `event: error`.
 */
/**
 * Streaming sanitizer for Nagham.
 *
 * - never trims or strips per token: leading spaces and whitespace-only tokens
 *   are preserved once the stream is open;
 * - buffers the first ~40 chars once, strips stock openers from that prefix and
 *   only then starts emitting;
 * - never emits the EMPTY_REPLY text mid-stream;
 * - runs leak detection on the accumulated text (rolling window), not per
 *   token, so a partial token cannot be mistaken for a leak (or vice versa).
 */
export const STREAM_OPENER_BUFFER = 40;
export const STREAM_LEAK_WINDOW = 2000;

export interface NaghamStreamSanitizer {
  push(token: string): { emit?: string; stop?: boolean };
  finish(): { emit?: string };
  readonly text: string;
  readonly stopped: boolean;
}

export function createNaghamStreamSanitizer(options: {
  openers?: string[];
  windowChars?: number;
} = {}): NaghamStreamSanitizer {
  const openers = options.openers ?? DEFAULT_STOCK_OPENERS;
  const windowChars = options.windowChars ?? STREAM_LEAK_WINDOW;
  let accumulated = '';
  let pending = '';
  let opened = false;
  let stopped = false;

  const checkLeak = (): boolean => {
    const window = accumulated.slice(-windowChars);
    return detectLeaks(window).length > 0;
  };

  return {
    push(token: string) {
      if (stopped) return {};
      accumulated += token;
      if (!opened) {
        pending += token;
        if (pending.length < STREAM_OPENER_BUFFER) return {};
        opened = true;
        const stripped = stripStockOpeners(pending, openers);
        pending = '';
        if (checkLeak()) {
          stopped = true;
          return { stop: true };
        }
        return stripped ? { emit: stripped } : {};
      }
      if (checkLeak()) {
        stopped = true;
        return { stop: true };
      }
      return { emit: token };
    },
    finish() {
      if (stopped || opened) return {};
      opened = true;
      const stripped = stripStockOpeners(pending, openers);
      pending = '';
      return stripped ? { emit: stripped } : {};
    },
    get text() {
      return accumulated;
    },
    get stopped() {
      return stopped;
    },
  };
}

/**
 * Abort lifecycle for one Nagham turn: aborts on the external signal (client
 * disconnect) or on the timeout, whichever comes first.
 */
export function createAbortLifecycle(external: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; abort: () => void; dispose: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * Streaming Nagham turn. Never streams a partial raw error: leaks stop the
 * stream with a safe `event: error`; the upstream is aborted on client
 * disconnect or timeout; the concurrency slot is released only after the
 * upstream settled.
 */
export async function streamNaghamReply(
  body: NaghamRequestBody,
  res: Response,
  persona: Persona = getPersona('nagham'),
  release: () => void = () => {},
  signal?: AbortSignal,
  clientFactory: (config: HysaConfig, signal?: AbortSignal) => AIClient = createClient,
): Promise<void> {
  const requestId = randomUUID().slice(0, 8);
  const lifecycle = createAbortLifecycle(signal, persona.rateLimits.requestTimeoutMs);
  const controller = { signal: lifecycle.signal };

  try {
    const messages = buildNaghamMessages(body);
    if (!messages) {
      sse(res, 'error', { error: 'NAGHAM_BAD_REQUEST', message: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic', requestId), requestId });
      return;
    }

    const config = await resolveNaghamConfig();
    const client = clientFactory(config, controller.signal);
    const systemPrompt = persona.buildSystemPrompt({ userName: body.userName });

    if (!client.sendMessageStream) {
      const response = await client.sendMessage(messages, systemPrompt, controller.signal);
      const sanitized = sanitizeReply(response.message, { language: 'arabic', requestId });
      sse(res, 'token', { text: sanitized.text });
      sse(res, 'done', { requestId });
      return;
    }

    const sanitizer = createNaghamStreamSanitizer();
    let emittedAny = false;
    let streamError: PersonaErrorCode | null = null;

    const emit = (text: string) => {
      if (!text) return;
      emittedAny = true;
      sse(res, 'token', { text });
    };

    await client.sendMessageStream(
      messages,
      systemPrompt,
      (event: StreamEvent) => {
        if (event.type === 'token') {
          if (controller.signal.aborted) return;
          const step = sanitizer.push(event.text);
          if (step.stop) {
            streamError = 'NAGHAM_INTERNAL';
            lifecycle.abort();
            return;
          }
          if (step.emit) emit(step.emit);
          return;
        }
        if (event.type === 'error') {
          streamError = categorizePersonaFailure(event.message);
          return;
        }
        if (event.type === 'done') {
          const tail = sanitizer.finish();
          if (tail.emit) emit(tail.emit);
        }
      },
      controller.signal,
    );

    if (streamError) {
      sse(res, 'error', { error: streamError, message: friendlyErrorMessage(streamError, 'arabic', requestId), requestId });
      return;
    }
    if (controller.signal.aborted) {
      sse(res, 'error', { error: 'NAGHAM_TIMEOUT', message: friendlyErrorMessage('NAGHAM_TIMEOUT', 'arabic', requestId), requestId });
      return;
    }
    if (!emittedAny) {
      // Only at the end - never mid-stream.
      sse(res, 'token', { text: friendlyErrorMessage('NAGHAM_EMPTY_REPLY', 'arabic', requestId) });
    }
    sse(res, 'done', { requestId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = controller.signal.aborted ? 'NAGHAM_TIMEOUT' : categorizePersonaFailure(message);
    sse(res, 'error', { error: code, message: friendlyErrorMessage(code, 'arabic', requestId), requestId });
  } finally {
    lifecycle.dispose();
    release();
  }
}
