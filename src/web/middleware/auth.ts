import type { Request, Response, NextFunction } from 'express';
import { createUser, authenticateUser, createSession, getUserBySessionToken, revokeSessionToken } from '../../auth/user-store.js';
import type { PublicUser } from '../../auth/user-store.js';

export interface AuthRequest extends Request {
  user?: PublicUser;
}

const COOKIE_NAME = 'hysa_session';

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

function setSessionCookie(res: Response, token: string, expiresAt: string): void {
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const parts = [
    COOKIE_NAME + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + maxAge,
  ];
  // Secure only when behind https; localhost dev stays usable.
  if (process.env.NODE_ENV === 'production' && process.env.HYSA_PUBLIC_URL?.startsWith('https://')) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

export function registerAuthRoutes(app: import('express').Express): void {
  app.use(attachUser);

  app.post('/api/auth/register', (req: AuthRequest, res: Response) => {
    try {
      const { email, password, displayName } = (req.body || {}) as { email?: string; password?: string; displayName?: string };
      const user = createUser({ email: String(email || ''), password: String(password || ''), displayName: String(displayName || '') });
      const session = createSession(user.id);
      setSessionCookie(res, session.token, session.expiresAt);
      res.json({ ok: true, user, token: session.token, expiresAt: session.expiresAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed';
      const status = /already registered/i.test(msg) ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/auth/login', (req: AuthRequest, res: Response) => {
    try {
      const { email, password } = (req.body || {}) as { email?: string; password?: string };
      const user = authenticateUser(String(email || ''), String(password || ''));
      if (!user) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const session = createSession(user.id);
      setSessionCookie(res, session.token, session.expiresAt);
      res.json({ ok: true, user, token: session.token, expiresAt: session.expiresAt });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Login failed' });
    }
  });

  app.post('/api/auth/logout', (req: AuthRequest, res: Response) => {
    try {
      const token = readSessionToken(req);
      revokeSessionToken(token);
      clearSessionCookie(res);
      res.json({ ok: true });
    } catch {
      clearSessionCookie(res);
      res.json({ ok: true });
    }
  });

  app.get('/api/auth/me', (req: AuthRequest, res: Response) => {
    res.json({ authenticated: !!req.user, user: req.user || null });
  });
}
