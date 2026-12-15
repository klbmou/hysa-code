import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { Server } from 'node:http';
import { isIP } from 'node:net';
import { securityHeaders } from './security.js';
import { getAllowedOrigins, isLoopbackAddress } from './security.js';
import { friendlyErrorMessage } from '../personas/guard.js';
import { createPublicCors, createPublicOriginGuard } from './public-surface.js';
import { createNaghamRouter, getNaghamApiKeys, assertNaghamKeysUsable } from './routes/nagham.routes.js';

let _publicServerRef: Server | null = null;
export function getPublicServerRef(): Server | null {
  return _publicServerRef;
}

const BODY_LIMIT = '256kb';

/** Bind address/port for the public server: env-driven with loopback defaults. */
export function resolvePublicBind(env: NodeJS.ProcessEnv = process.env): { port: number; host: string } {
  const rawPort = parseInt(env.HYSA_PUBLIC_PORT || '8788', 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 8788;
  return { port, host: env.HYSA_PUBLIC_HOST || '127.0.0.1' };
}

/**
 * Fail closed: in tunnel/public mode the Nagham surface must have keys
 * configured, otherwise it would refuse every request anyway.
 */
export function assertPublicStartupConfig(env: NodeJS.ProcessEnv = process.env): void {
  const tunnelMode = env.NODE_ENV === 'production' || !!env.HYSA_PUBLIC_URL;
  const keys = getNaghamApiKeys(env.HYSA_NAGHAM_API_KEYS);
  if (tunnelMode && keys.length === 0) {
    throw new Error(
      'HYSA_NAGHAM_API_KEYS is required when NODE_ENV=production or HYSA_PUBLIC_URL is set. Refusing to start the public Nagham server without client keys.',
    );
  }
  assertNaghamKeysUsable(keys);
}

function parseHostname(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(1, end) : value;
  }
  const idx = value.lastIndexOf(':');
  return idx > 0 ? value.slice(0, idx) : value;
}

/**
 * Host allowlist for the public surface (DNS-rebinding protection).
 * Loopback names/IPs are always allowed; the tunnel hostname must be listed in
 * HYSA_ALLOWED_HOSTS or be the hostname of HYSA_PUBLIC_URL.
 */
export function createPublicHostGuard(env: NodeJS.ProcessEnv = process.env): (req: Request, res: Response, next: NextFunction) => void {
  const allowedHosts = new Set<string>(
    (env.HYSA_ALLOWED_HOSTS || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  if (env.HYSA_PUBLIC_URL) {
    try {
      const url = new URL(env.HYSA_PUBLIC_URL);
      allowedHosts.add(url.hostname.toLowerCase());
      allowedHosts.add(url.host.toLowerCase());
    } catch {
      // invalid URL: nothing added
    }
  }

  return (req, res, next) => {
    const hostHeader = req.headers.host;
    if (typeof hostHeader !== 'string' || !hostHeader.trim()) {
      res.status(400).json({ ok: false, error: 'HOST_REQUIRED' });
      return;
    }
    const host = hostHeader.trim().toLowerCase();
    const hostname = parseHostname(host);
    if (hostname === 'localhost' || isIP(hostname) !== 0 || isLoopbackAddress(hostname)) {
      next();
      return;
    }
    if (allowedHosts.has(hostname) || allowedHosts.has(host)) {
      next();
      return;
    }
    res.status(403).json({ ok: false, error: 'HOST_NOT_ALLOWED' });
  };
}

/**
 * Builds the public, tunnel-facing app: ONLY /api/nagham/* and a minimal
 * /api/health. The coding server is never mounted here.
 */
export function createPublicApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');

  const allowed = getAllowedOrigins();

  app.use(express.json({ limit: BODY_LIMIT }));
  app.use(createPublicCors(allowed));
  app.use(securityHeaders);
  app.use(createPublicHostGuard());
  app.use(createPublicOriginGuard(allowed));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/nagham', createNaghamRouter({ keys: getNaghamApiKeys() }));

  // Anything outside the Nagham surface: JSON 404, no detail, no coding routes.
  app.use((_req: Request, res: Response) => {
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
 * Starts the public (tunnel-facing) server on HYSA_PUBLIC_PORT (default 8788),
 * bound to loopback by default because the tunnel runs on the same machine.
 * Fails closed in tunnel mode when no Nagham keys are configured.
 */
export function startPublicServer(
  port?: number,
  host?: string,
): Promise<void> {
  assertPublicStartupConfig();
  const bind = resolvePublicBind();
  const listenPort = port ?? bind.port;
  const listenHost = host ?? bind.host;
  const app = createPublicApp();
  return new Promise<void>((resolve, reject) => {
    const server = app.listen(listenPort, listenHost, () => {
      _publicServerRef = server;
      console.log(`\n  [HYSA Public] Nagham-only server on http://${listenHost}:${listenPort}`);
      resolve();
    });
    server.once('error', reject);
  });
}
