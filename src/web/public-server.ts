import express from 'express';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { Server } from 'node:http';
import { loadConfig, PROVIDER_DEFAULTS } from '../config/keys.js';
import type { HysaConfig } from '../config/keys.js';
import { getPersona } from '../personas/registry.js';
import type { Persona } from '../personas/types.js';
import {
  sanitizeReply,
  friendlyErrorMessage,
  categorizePersonaFailure,
} from '../personas/guard.js';
import { createClient } from '../ai/client.js';
import type { Message, StreamEvent } from '../ai/types.js';
import { detectSecrets } from '../utils/secrets.js';
import { RateLimiter } from './rate-limiter.js';
import {
  getAllowedOrigins,
  isLoopbackAddress,
  securityHeaders,
} from './security.js';
import { randomUUID } from 'node:crypto';

let _publicServerRef: Server | null = null;
export function getPublicServerRef(): Server | null {
  return _publicServerRef;
}

const BODY_LIMIT = '256kb';

interface NaghamRequestBody {
  messages?: { role: string; content: string }[];
  message?: string;
  userName?: string;
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '').toLowerCase();
}

/** Public-surface CORS: exact-origin allowlist only, never reflects arbitrary origins. */
export function createPublicCors(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Vary', 'Origin');
    const originHeader = req.headers.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';

    if (!origin) {
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      return next();
    }

    if (!getAllowedOrigins().has(normalizeOrigin(origin))) {
      if (req.method === 'OPTIONS') {
        res.status(403).json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' });
        return;
      }
      return next();
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

/** Origin guard for the public surface: reject any cross-origin request not in the allowlist. */
export function createPublicOriginGuard(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const originHeader = req.headers.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';
    if (!origin) return next();
    if (getAllowedOrigins().has(normalizeOrigin(origin))) return next();
    res.status(403).json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' });
  };
}

/** Parse HYSA_NAGHAM_API_KEYS: comma separated list of keys. */
export function getNaghamApiKeys(raw?: string): string[] {
  const value = raw ?? process.env.HYSA_NAGHAM_API_KEYS ?? '';
  return value
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

function extractHeaderKey(req: Request): string | null {
  const header = req.headers['x-api-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1].trim();
  }
  return null;
}

/**
 * Header-only API key guard. Keys are never accepted from the query string.
 * The resolved key is stored on res.locals for per-key rate limiting.
 */
export function createNaghamKeyGuard(keys: string[] = getNaghamApiKeys()): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (keys.length === 0) {
      res.status(503).json({
        ok: false,
        error: 'NAGHAM_KEYS_NOT_CONFIGURED',
        message: friendlyErrorMessage('NAGHAM_UNAUTHORIZED', 'arabic'),
      });
      return;
    }
    const provided = extractHeaderKey(req);
    if (!provided || !keys.includes(provided)) {
      res.status(401).json({
        ok: false,
        error: 'NAGHAM_UNAUTHORIZED',
        message: friendlyErrorMessage('NAGHAM_UNAUTHORIZED', 'arabic'),
      });
      return;
    }
    res.locals.naghamKey = provided;
    next();
  };
}

/** Client IP: CF-Connecting-IP only when the direct peer is loopback. */
export function getPublicClientIP(req: Request): string {
  const peer = req.socket?.remoteAddress || '';
  if (isLoopbackAddress(peer)) {
    const cf = req.headers['cf-connecting-ip'];
    const raw = Array.isArray(cf) ? cf[0] : cf;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return peer || 'unknown';
}

/**
 * Simple concurrency cap. Rejects with 503 when the persona is already
 * handling maxConcurrency requests.
 */
export class ConcurrencyGate {
  private active = 0;
  constructor(private readonly max: number) {}

  get inFlight(): number {
    return this.active;
  }

  tryEnter(): (() => void) | null {
    if (this.active >= this.max) return null;
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
    };
  }
}

function buildMessages(body: NaghamRequestBody): Message[] | null {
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

async function resolveNaghamConfig(persona: Persona): Promise<HysaConfig> {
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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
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

interface NaghamReply {
  reply: string;
  errorCode?: string;
  status: number;
  requestId: string;
}

async function generateNaghamReply(
  body: NaghamRequestBody,
  persona: Persona,
  release: () => void,
): Promise<NaghamReply> {
  const requestId = randomUUID().slice(0, 8);
  try {
    const messages = buildMessages(body);
    if (!messages) {
      return { reply: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic', requestId), errorCode: 'NAGHAM_BAD_REQUEST', status: 400, requestId };
    }

    const config = await resolveNaghamConfig(persona);
    const client = createClient(config);
    const systemPrompt = persona.buildSystemPrompt({ userName: body.userName });
    const response = await withTimeout(
      client.sendMessage(messages, systemPrompt),
      persona.rateLimits.requestTimeoutMs,
    );

    const sanitized = sanitizeReply(response.message, {
      language: 'arabic',
      requestId,
      secretPatterns: [],
    });
    // detectSecrets returns matches; the guard only needs the patterns applied
    // over text, so run it once more for clarity in reasons.
    if (detectSecrets(response.message).length > 0) {
      return { reply: friendlyErrorMessage('NAGHAM_INTERNAL', 'arabic', requestId), errorCode: 'NAGHAM_INTERNAL', status: 200, requestId };
    }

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

/**
 * Builds the public Nagham-only Express app. It shares only the LLM client
 * layer with the coding server: no chat.controller, planner, tool plans,
 * project context, task classifier, YOLO or coding addenda.
 */
export function createPublicApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');

  const persona = getPersona('nagham');
  const keys = getNaghamApiKeys();
  const perIpLimiter = new RateLimiter({ windowMs: persona.rateLimits.windowMs, maxRequests: persona.rateLimits.perIpMaxRequests });
  const perKeyLimiter = new RateLimiter({ windowMs: persona.rateLimits.windowMs, maxRequests: persona.rateLimits.perKeyMaxRequests });
  const gate = new ConcurrencyGate(persona.rateLimits.maxConcurrency);

  app.use(express.json({ limit: BODY_LIMIT }));
  app.use(createPublicCors());
  app.use(securityHeaders);
  app.use(createPublicOriginGuard());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const naghamGuard: RequestHandler[] = [
    createNaghamKeyGuard(keys),
    (req, res, next) => {
      const ip = getPublicClientIP(req);
      const key = String(res.locals.naghamKey || '');
      const ipCheck = perIpLimiter.check(`ip:${ip}`);
      if (!ipCheck.allowed) {
        res.setHeader('Retry-After', String(ipCheck.retryAfter));
        res.status(429).json({ ok: false, error: 'NAGHAM_RATE_LIMITED', message: friendlyErrorMessage('NAGHAM_RATE_LIMITED', 'arabic') });
        return;
      }
      const keyCheck = perKeyLimiter.check(`key:${key}`);
      if (!keyCheck.allowed) {
        res.setHeader('Retry-After', String(keyCheck.retryAfter));
        res.status(429).json({ ok: false, error: 'NAGHAM_RATE_LIMITED', message: friendlyErrorMessage('NAGHAM_RATE_LIMITED', 'arabic') });
        return;
      }
      next();
    },
  ];

  app.post('/api/nagham/chat', ...naghamGuard, async (req: Request, res: Response) => {
    const release = gate.tryEnter();
    if (!release) {
      res.status(503).json({ ok: false, error: 'NAGHAM_BUSY', message: friendlyErrorMessage('NAGHAM_BUSY', 'arabic') });
      return;
    }
    const result = await generateNaghamReply(req.body as NaghamRequestBody, persona, release);
    res.status(result.status).json({
      ok: !result.errorCode,
      message: result.reply,
      error: result.errorCode,
      requestId: result.requestId,
    });
  });

  app.post('/api/nagham/stream', ...naghamGuard, async (req: Request, res: Response) => {
    const release = gate.tryEnter();
    if (!release) {
      res.status(503).json({ ok: false, error: 'NAGHAM_BUSY', message: friendlyErrorMessage('NAGHAM_BUSY', 'arabic') });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const heartbeat = setInterval(() => {
      try { res.write(': heartbeat\n\n'); } catch { /* disconnected */ }
    }, 15_000);
    heartbeat.unref?.();

    const writeEvent = (event: string) => {
      try { res.write(event); } catch { /* client disconnected */ }
    };

    try {
      const body = req.body as NaghamRequestBody;
      const requestId = randomUUID().slice(0, 8);
      const messages = buildMessages(body);
      if (!messages) {
        writeEvent(`event: error\ndata: ${JSON.stringify({ error: 'NAGHAM_BAD_REQUEST', message: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic', requestId), requestId })}\n\n`);
        return;
      }

      const config = await resolveNaghamConfig(persona);
      const client = createClient(config);
      const systemPrompt = persona.buildSystemPrompt({ userName: body.userName });

      const run = async () => {
        if (!client.sendMessageStream) {
          const response = await client.sendMessage(messages, systemPrompt);
          const sanitized = sanitizeReply(response.message, { language: 'arabic', requestId });
          writeEvent(`event: token\ndata: ${JSON.stringify({ text: sanitized.text })}\n\n`);
          writeEvent(`event: done\ndata: ${JSON.stringify({ requestId })}\n\n`);
          return;
        }
        await client.sendMessageStream(messages, systemPrompt, (event: StreamEvent) => {
          if (event.type === 'token') {
            const sanitized = sanitizeReply(event.text, { language: 'arabic', requestId });
            if (!sanitized.leaked) {
              writeEvent(`event: token\ndata: ${JSON.stringify({ text: sanitized.text })}\n\n`);
            }
            return;
          }
          if (event.type === 'error') {
            const code = categorizePersonaFailure(event.message);
            writeEvent(`event: error\ndata: ${JSON.stringify({ error: code, message: friendlyErrorMessage(code, 'arabic', requestId), requestId })}\n\n`);
            return;
          }
          if (event.type === 'done') {
            writeEvent(`event: done\ndata: ${JSON.stringify({ requestId })}\n\n`);
          }
        });
      };

      await withTimeout(run(), persona.rateLimits.requestTimeoutMs);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = categorizePersonaFailure(message);
      writeEvent(`event: error\ndata: ${JSON.stringify({ error: code, message: friendlyErrorMessage(code, 'arabic') })}\n\n`);
    } finally {
      clearInterval(heartbeat);
      release();
      res.end();
    }
  });

  // Catch-all for anything outside the Nagham surface: JSON 404, no detail.
  app.use((req: Request, res: Response) => {
    res.status(404).json({ ok: false, error: 'NOT_FOUND', message: friendlyErrorMessage('NAGHAM_NOT_FOUND', 'arabic') });
  });

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE', message: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic') });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ ok: false, error: 'INVALID_JSON', message: friendlyErrorMessage('NAGHAM_BAD_REQUEST', 'arabic') });
      return;
    }
    res.status(500).json({ ok: false, error: 'NAGHAM_INTERNAL', message: friendlyErrorMessage('NAGHAM_INTERNAL', 'arabic') });
  });

  return app;
}

/**
 * Starts the public (tunnel-facing) server. Only /api/nagham/* and a minimal
 * /api/health are mounted. The coding server is never exposed here.
 */
export function startPublicServer(port = parseInt(process.env.HYSA_PUBLIC_PORT || '8788', 10), host = '127.0.0.1'): Promise<void> {
  const app = createPublicApp();
  return new Promise<void>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      _publicServerRef = server;
      console.log(`\n  [HYSA Public] Nagham-only server on http://${host}:${port}`);
      resolve();
    });
    server.once('error', reject);
  });
}
