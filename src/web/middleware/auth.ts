import type { Request, Response, NextFunction } from 'express';
import { createUser, authenticateUser, createSession, getUserBySessionToken, revokeSessionToken, deleteUserAccount } from '../../auth/user-store.js';
import type { PublicUser } from '../../auth/user-store.js';
import { deleteUserMemory } from '../../auth/user-memory.js';
import { isLocalRequest, hasProxyHeaders, getClientIP, rateLimitResponse } from '../security.js';
import { RateLimiter } from '../rate-limiter.js';

export interface AuthRequest extends Request {
  user?: PublicUser;
}

const COOKIE_NAME = 'hysa_session';
const loginIpLimiter = new RateLimiter({ windowMs: 10 * 60_000, maxRequests: 10 });
const loginUserLimiter = new RateLimiter({ windowMs: 10 * 60_000, maxRequests: 10 });
const registerIpLimiter = new RateLimiter({ windowMs: 60 * 60_000, maxRequests: 10 });

function normEmailKey(email: string): string { return String(email || '').trim().toLowerCase().slice(0, 254); }

export function isJsonRequest(req: Request): boolean {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  return ct.includes('application/json');
}

export function requireJson(req: Request, res: Response, next: NextFunction): void {
  // CSRF hardening for cookie-authenticated routes: require application/json.
  if (!isJsonRequest(req)) { res.status(415).json({ error: 'Content-Type must be application/json' }); return; }
  next();
}

export function isRealLocalRequest(req: Request): boolean {
  return isLocalRequest(req) && !hasProxyHeaders(req);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function readSessionToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[COOKIE_NAME] || undefined;
}

export function attachUser(req: AuthRequest, _res: Response, next: NextFunction): void {
  try {
    const token = readSessionToken(req);
    const user = getUserBySessionToken(token);
    if (user) req.user = user;
  } catch {
    // ignore auth parse errors; treat as unauthenticated
  }
  next();
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

function shouldUseSecureCookie(req: Request): boolean {
  if (process.env.HYSA_COOKIE_SECURE === 'true') return true;
  if (process.env.HYSA_COOKIE_SECURE === 'false') return false;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (xfProto === 'https') return true;
  const cfVisitor = String(req.headers['cf-visitor'] || '');
  if (cfVisitor.includes('"scheme":"https"')) return true;
  return !!process.env.HYSA_PUBLIC_URL?.startsWith('https://');
}

function setSessionCookie(req: Request, res: Response, token: string, expiresAt: string): void {
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const parts = [
    COOKIE_NAME + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + maxAge,
  ];
  if (shouldUseSecureCookie(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'];
  if (shouldUseSecureCookie(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function genericAuthError(_err: unknown): { status: number; error: string } {
  return { status: 401, error: 'Invalid email or password' };
}

export function registerAuthRoutes(app: import('express').Express): void {
  app.use(attachUser);

  app.post('/api/auth/register', requireJson, async (req: AuthRequest, res: Response) => {
    const ip = getClientIP(req);
    const rl = registerIpLimiter.check(ip);
    if (!rl.allowed) return rateLimitResponse(res, rl.retryAfter);
    try {
      const body = (req.body || {}) as { email?: string; password?: string; displayName?: string; inviteCode?: string };
      const user = await createUser({ email: String(body.email || ''), password: String(body.password || ''), displayName: String(body.displayName || ''), inviteCode: String(body.inviteCode || '') });
      const session = await createSession(user.id);
      setSessionCookie(req, res, session.token, session.expiresAt);
      res.json({ ok: true, user, token: session.token, expiresAt: session.expiresAt });
    } catch (_err) {
      // generic to avoid enumeration/policy leaks
      res.status(400).json({ error: 'Registration failed' });
    }
  });

  app.post('/api/auth/login', requireJson, async (req: AuthRequest, res: Response) => {
    const ip = getClientIP(req);
    const body = (req.body || {}) as { email?: string; password?: string };
    const emailKey = normEmailKey(String(body.email || ''));
    const ipRl = loginIpLimiter.check(ip);
    const userRl = loginUserLimiter.check(emailKey ? (ip + '|' + emailKey) : ip);
    if (!ipRl.allowed) return rateLimitResponse(res, ipRl.retryAfter);
    if (!userRl.allowed) return rateLimitResponse(res, userRl.retryAfter);
    try {
      const user = await authenticateUser(String(body.email || ''), String(body.password || ''));
      if (!user) {
        const e = genericAuthError(null);
        res.status(e.status).json({ error: e.error });
        return;
      }
      const session = await createSession(user.id);
      setSessionCookie(req, res, session.token, session.expiresAt);
      res.json({ ok: true, user, token: session.token, expiresAt: session.expiresAt });
    } catch (_err) {
      res.status(401).json({ error: 'Invalid email or password' });
    }
  });

  app.post('/api/auth/logout', requireJson, async (req: AuthRequest, res: Response) => {
    try {
      const token = readSessionToken(req);
      await revokeSessionToken(token);
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch {
      clearSessionCookie(req, res);
      res.json({ ok: true });
    }
  });

  app.get('/api/auth/me', (req: AuthRequest, res: Response) => {
    res.json({ authenticated: !!req.user, user: req.user || null });
  });

  app.delete('/api/account', requireAuth, requireJson, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.id;
      await deleteUserAccount(uid);
      await deleteUserMemory(uid);
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete account' });
    }
  });
}
