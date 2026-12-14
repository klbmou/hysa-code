import type { Request, RequestHandler } from 'express';
import { isLoopbackAddress } from './security.js';

/** Client IP for tunnel-facing requests: CF-Connecting-IP only when the peer is loopback. */
export function getPublicClientIP(req: Request): string {
  const peer = req.socket?.remoteAddress || '';
  if (isLoopbackAddress(peer)) {
    const cf = req.headers['cf-connecting-ip'];
    const raw = Array.isArray(cf) ? cf[0] : cf;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return peer || 'unknown';
}

/** Exact-origin CORS for the public surface. Never reflects an arbitrary origin. */
export function createPublicCors(allowed: Set<string>): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Vary', 'Origin');
    const originHeader = req.headers.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';
    const normalized = origin.trim().replace(/\/+$/, '').toLowerCase();

    if (!origin) {
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      return next();
    }

    if (!allowed.has(normalized)) {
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

/** Reject any cross-origin request whose Origin is not exactly allowlisted. */
export function createPublicOriginGuard(allowed: Set<string>): RequestHandler {
  return (req, res, next) => {
    const originHeader = req.headers.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';
    if (!origin) return next();
    const normalized = origin.trim().replace(/\/+$/, '').toLowerCase();
    if (allowed.has(normalized)) return next();
    res.status(403).json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' });
  };
}

/** Caps in-flight requests so a tunnel cannot exhaust the local machine. */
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
