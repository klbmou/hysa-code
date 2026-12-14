import express from 'express';
import type { Request, Response, RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { getPersona } from '../../personas/registry.js';
import { friendlyErrorMessage } from '../../personas/guard.js';
import { RateLimiter } from '../rate-limiter.js';
import { getPublicClientIP, ConcurrencyGate } from '../public-surface.js';
import { isRemoteOrProxiedRequest } from '../security.js';
import { generateNaghamReply, streamNaghamReply } from '../controllers/nagham.controller.js';
import type { NaghamRequestBody } from '../controllers/nagham.controller.js';

/** Timing-safe key comparison (never short-circuits on content). */
function keyMatches(provided: string, valid: string): boolean {
  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(valid, 'utf-8');
  if (a.length !== b.length) {
    // Compare against a same-length buffer so the work done does not depend on
    // the supplied key's content.
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Header-only API key guard for the Nagham surface.
 * Keys are never accepted from the query string.
 *
 * With `allowLocalUi`, a direct loopback request (no proxy headers) may pass
 * without a key: that is the same-origin local web UI, and no key is ever
 * shipped to the browser. Any remote or proxied request still needs a key.
 */
export function createNaghamKeyGuard(keys: string[], allowLocalUi = false): RequestHandler {
  return (req: Request, res: Response, next) => {
    if (allowLocalUi && !isRemoteOrProxiedRequest(req)) {
      res.locals.naghamKey = 'local-ui';
      next();
      return;
    }
    if (keys.length === 0) {
      res.status(503).json({
        ok: false,
        error: 'NAGHAM_KEYS_NOT_CONFIGURED',
        message: friendlyErrorMessage('NAGHAM_UNAUTHORIZED', 'arabic'),
      });
      return;
    }
    const header = req.headers['x-api-key'];
    let provided = typeof header === 'string' ? header.trim() : '';
    if (!provided) {
      const auth = req.headers.authorization;
      const match = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
      if (match) provided = match[1].trim();
    }
    if (!provided || !keys.some((k) => keyMatches(provided, k))) {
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

/** Parse HYSA_NAGHAM_API_KEYS: comma separated list of keys. */
export function getNaghamApiKeys(raw?: string): string[] {
  const value = raw ?? process.env.HYSA_NAGHAM_API_KEYS ?? '';
  return value.split(',').map((k) => k.trim()).filter(Boolean);
}

export interface NaghamRouterOptions {
  keys?: string[];
  /** Allow the same-origin local UI (direct loopback, no proxy headers) without a key. */
  allowLocalUi?: boolean;
}

/**
 * Nagham-only router: /api/nagham/chat and /api/nagham/stream.
 * It shares only the LLM client layer, never the coding chat pipeline.
 */
export function createNaghamRouter(options: NaghamRouterOptions = {}): express.Router {
  const router = express.Router();
  const persona = getPersona('nagham');
  const keys = options.keys ?? getNaghamApiKeys();
  const perIpLimiter = new RateLimiter({ windowMs: persona.rateLimits.windowMs, maxRequests: persona.rateLimits.perIpMaxRequests });
  const perKeyLimiter = new RateLimiter({ windowMs: persona.rateLimits.windowMs, maxRequests: persona.rateLimits.perKeyMaxRequests });
  const gate = new ConcurrencyGate(persona.rateLimits.maxConcurrency);

  const keyGuard = createNaghamKeyGuard(keys, options.allowLocalUi === true);

  const limitGuard: RequestHandler = (req, res, next) => {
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
  };

  router.post('/chat', keyGuard, limitGuard, async (req: Request, res: Response) => {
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

  router.post('/stream', keyGuard, limitGuard, async (req: Request, res: Response) => {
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

    try {
      await streamNaghamReply(req.body as NaghamRequestBody, res, persona, release);
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  return router;
}
