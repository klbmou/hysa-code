import type { Response } from 'express';
import { loadConfig, PROVIDER_DEFAULTS } from '../../config/keys.js';
import type { HysaConfig } from '../../config/keys.js';
import { getPersona } from '../../personas/registry.js';
import type { Persona } from '../../personas/types.js';
import { sanitizeReply, friendlyErrorMessage, categorizePersonaFailure } from '../../personas/guard.js';
import { createClient } from '../../ai/client.js';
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
export async function streamNaghamReply(
  body: NaghamRequestBody,
  res: Response,
  persona: Persona = getPersona('nagham'),
  release: () => void = () => {},
): Promise<void> {
  const requestId = randomUUID().slice(0, 8);
  try {
    const messages = buildNaghamMessages(body);
    if (!messages) {
      sse(res, 'error', { error: 'NAGHAM_BAD_REQUEST', message: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic', requestId), requestId });
      return;
    }

    const config = await resolveNaghamConfig();
    const client = createClient(config);
    const systemPrompt = persona.buildSystemPrompt({ userName: body.userName });

    const run = async () => {
      if (!client.sendMessageStream) {
        const response = await client.sendMessage(messages, systemPrompt);
        const sanitized = sanitizeReply(response.message, { language: 'arabic', requestId });
        sse(res, 'token', { text: sanitized.text });
        sse(res, 'done', { requestId });
        return;
      }
      await client.sendMessageStream(messages, systemPrompt, (event: StreamEvent) => {
        if (event.type === 'token') {
          const sanitized = sanitizeReply(event.text, { language: 'arabic', requestId });
          if (!sanitized.leaked) sse(res, 'token', { text: sanitized.text });
          return;
        }
        if (event.type === 'error') {
          const code = categorizePersonaFailure(event.message);
          sse(res, 'error', { error: code, message: friendlyErrorMessage(code, 'arabic', requestId), requestId });
          return;
        }
        if (event.type === 'done') {
          sse(res, 'done', { requestId });
        }
      });
    };

    await withNaghamTimeout(run(), persona.rateLimits.requestTimeoutMs);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = categorizePersonaFailure(message);
    sse(res, 'error', { error: code, message: friendlyErrorMessage(code, 'arabic', requestId), requestId });
  } finally {
    release();
  }
}
