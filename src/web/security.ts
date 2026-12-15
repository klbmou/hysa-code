import type { Request, Response, NextFunction } from 'express';
import { isIP } from 'node:net';
import { timingSafeEqual } from 'node:crypto';

/**
 * Origins always allowed for the local web UI / Vite dev server.
 * HYSA_ALLOWED_ORIGINS extends (never replaces) this list.
 */
const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:8787',
  'http://127.0.0.1:8787',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'cf-connecting-ip', 'cf-ray'] as const;

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '').toLowerCase();
}

export function getAllowedOrigins(explicit?: string): Set<string> {
  const raw = explicit ?? process.env.HYSA_ALLOWED_ORIGINS;
  const extra = raw ? raw.split(',') : [];
  const all = [...DEFAULT_ALLOWED_ORIGINS, ...extra];
  return new Set(all.map(normalizeOrigin).filter(Boolean));
}

export function isLoopbackAddress(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (v4 === '::1' || v4 === 'localhost') return true;
  return isIP(v4) === 4 && (v4 === '127.0.0.1' || v4.startsWith('127.'));
}

export function hasProxyHeaders(req: Request): boolean {
  for (const name of PROXY_HEADERS) {
    const value = req.headers?.[name];
    if (value !== undefined && value !== '') return true;
  }
  return false;
}

/**
 * True when the request may have been relayed through a proxy/tunnel even if
 * the TCP peer is loopback (same-host tunnel) — or when the process itself is
 * configured as a public/tunnel server.
 */
export function isRemoteOrProxiedRequest(req: Request): boolean {
  if (process.env.HYSA_PUBLIC_URL) return true;
  if (hasProxyHeaders(req)) return true;
  const peer = req.socket?.remoteAddress;
  if (!peer) return false;
  return !isLoopbackAddress(peer);
}

/** Local = direct loopback peer, no proxy headers, no public tunnel configured. */
export function isLocalRequest(req: Request): boolean {
  if (process.env.HYSA_PUBLIC_URL) return false;
  if (hasProxyHeaders(req)) return false;
  const peer = req.socket?.remoteAddress;
  if (!peer) return false;
  return isLoopbackAddress(peer);
}

function extractApiKey(req: Request): string {
  const headerKey = req.headers?.['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) return headerKey.trim();
  if (Array.isArray(headerKey) && headerKey.length > 0 && headerKey[0].trim()) return headerKey[0].trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1].trim();
  }
  return '';
}

function keysEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    try {
      timingSafeEqual(a, Buffer.alloc(a.length));
    } catch {
      /* ignore */
    }
    return false;
  }
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function requiresConfiguredKey(): boolean {
  return !!process.env.HYSA_PUBLIC_URL || process.env.NODE_ENV === 'production';
}

/** Fail closed: production/tunnel mode without an access key must not start. */
export function assertStartupSecurityConfig(): void {
  if (requiresConfiguredKey() && !process.env.HYSA_PUBLIC_API_KEY) {
    throw new Error(
      'HYSA_PUBLIC_API_KEY is required when NODE_ENV=production or HYSA_PUBLIC_URL is set. Refusing to start an unauthenticated public server.',
    );
  }
}

export function createPublicAccessGuard(): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const apiKey = process.env.HYSA_PUBLIC_API_KEY;

    if (!apiKey) {
      if (requiresConfiguredKey()) {
        res.status(503).json({
          error: 'PUBLIC_ACCESS_KEY_REQUIRED',
          message: 'This server is running in public mode without HYSA_PUBLIC_API_KEY configured.',
        });
        return;
      }
      // Dev mode with no key: only direct local requests are allowed.
      if (isRemoteOrProxiedRequest(req)) {
        res.status(401).json({
          error: 'PUBLIC_ACCESS_KEY_REQUIRED',
          message: 'Set HYSA_PUBLIC_API_KEY to allow non-local access.',
        });
        return;
      }
      return next();
    }

    if (!isRemoteOrProxiedRequest(req)) return next();

    const provided = extractApiKey(req);
    if (provided && keysEqual(provided, apiKey)) return next();

    res.status(401).json({
      error: 'PUBLIC_ACCESS_KEY_REQUIRED',
      message: 'Provide a valid key via x-api-key or Authorization: Bearer.',
    });
  };
}

/**
 * Local-only endpoints (file access, config, logs, debug, dangerous actions).
 * Never reachable through a proxy/tunnel, in every mode.
 */
export function createLocalOnlyGuard(options?: { requireKey?: boolean }): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    if (isRemoteOrProxiedRequest(req)) {
      console.log(`[Security] blocked local-only endpoint=${req.originalUrl} reason=remote-or-proxied`);
      res.status(403).json({
        error: 'LOCAL_ONLY',
        message: 'This endpoint is only available from the local machine.',
      });
      return;
    }

    if (options?.requireKey) {
      const apiKey = process.env.HYSA_PUBLIC_API_KEY;
      if (apiKey) {
        const provided = extractApiKey(req);
        if (!provided || !keysEqual(provided, apiKey)) {
          res.status(401).json({
            error: 'PUBLIC_ACCESS_KEY_REQUIRED',
            message: 'Provide a valid key via x-api-key or Authorization: Bearer.',
          });
          return;
        }
      }
    }

    next();
  };
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

export function createCorsMiddleware(): (req: Request, res: Response, next: NextFunction) => void {
  const allowed = getAllowedOrigins();
  return (req, res, next) => {
    res.setHeader('Vary', 'Origin');
    const originHeader = req.headers?.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';

    // No Origin (native clients, curl, mobile) — pass through, no CORS grant.
    if (!origin) {
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      return next();
    }

    if (!allowed.has(normalizeOrigin(origin))) {
      // Never reflect arbitrary origins. Preflights fail closed; the origin
      // guard rejects actual cross-origin requests.
      if (req.method === 'OPTIONS') {
        res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED', message: 'Origin is not in the allowlist.' });
        return;
      }
      return next();
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, Authorization');
    res.setHeader('Access-Control-Allow-Credentials', 'true');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

export function getClientIP(req: Request): string {
  const trustProxyRaw = process.env.HYSA_TRUST_PROXY;
  const trustProxy = !!trustProxyRaw && !/^(0|false|no|off)$/i.test(trustProxyRaw.trim());
  const peer = req.socket?.remoteAddress || '';

  if (trustProxy) {
    const forwarded = req.headers?.['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    if (typeof raw === 'string' && raw.trim()) {
      // Never trust the LEFTMOST entry: the client can forge it. Use the hop
      // nearest to us (the rightmost), which the last trusted proxy appended.
      const hops = raw.split(',').map(h => h.trim()).filter(Boolean);
      const nearest = hops[hops.length - 1];
      if (nearest) return nearest;
    }
  }

  // Same-host tunnel: Cloudflare headers are trusted only when the direct TCP
  // peer is loopback. Never trust them from a remote peer.
  if (isLoopbackAddress(peer)) {
    const cf = req.headers?.['cf-connecting-ip'];
    const cfRaw = Array.isArray(cf) ? cf[0] : cf;
    if (typeof cfRaw === 'string' && cfRaw.trim()) return cfRaw.trim();
  }

  if (peer) return peer;
  return req.ip || 'unknown';
}

export function createOriginGuard(options?: {
  isProduction?: boolean;
  allowedOrigins?: string;
}): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const allowed = getAllowedOrigins(options?.allowedOrigins);
    const originHeader = req.headers?.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';

    if (!origin) return next();
    if (allowed.has(normalizeOrigin(origin))) return next();

    console.log(`[Security] blocked origin=${origin} reason=allowlist mismatch`);
    res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' });
  };
}

function parseHostname(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end > 0) return value.slice(1, end);
  }
  const colon = value.lastIndexOf(':');
  if (colon > -1 && value.indexOf(':') === colon) return value.slice(0, colon);
  return value;
}

/**
 * Host-header allowlist against DNS-rebinding. Allowed: localhost, IP literals,
 * and the host configured via HYSA_PUBLIC_URL (exact host[:port] or hostname).
 */
export function createHostGuard(options?: { allowedHosts?: string[] }): (req: Request, res: Response, next: NextFunction) => void {
  let publicHost = '';
  let publicHostname = '';
  if (process.env.HYSA_PUBLIC_URL) {
    try {
      const url = new URL(process.env.HYSA_PUBLIC_URL);
      publicHost = url.host.toLowerCase();
      publicHostname = url.hostname.toLowerCase();
    } catch {
      publicHost = '';
    }
  }
  const explicit = (options?.allowedHosts ?? []).map(h => h.trim().toLowerCase()).filter(Boolean);

  return (req, res, next) => {
    const hostHeader = req.headers?.host;
    if (typeof hostHeader !== 'string' || !hostHeader.trim()) return next();

    const host = hostHeader.trim().toLowerCase();
    const hostname = parseHostname(host);

    if (hostname === 'localhost' || isIP(hostname) !== 0) return next();
    if (publicHost && (host === publicHost || hostname === publicHostname)) return next();
    if (explicit.includes(host) || explicit.includes(hostname)) return next();

    console.log(`[Security] blocked host=${host} reason=host allowlist mismatch`);
    res.status(403).json({ error: 'HOST_NOT_ALLOWED' });
  };
}

export function createEndpointBlocker(options: {
  envVar: string;
  label: string;
  isProduction?: boolean;
}): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    // Default-deny in every mode; explicit opt-in is required.
    if (process.env[options.envVar] === 'true') return next();

    console.log(`[Security] blocked ${options.label} endpoint=${req.originalUrl} reason=${options.envVar} not set`);
    res.status(403).json({
      error: 'ENDPOINT_DISABLED',
      message: `This endpoint is disabled. Set ${options.envVar}=true to enable it.`,
    });
  };
}

export function rateLimitResponse(res: Response, retryAfter: number): void {
  res.setHeader('Retry-After', String(retryAfter));
  res.status(429).json({
    error: 'RATE_LIMITED',
    message: 'Too many requests. Please wait and try again.',
    retryAfter,
  });
}
