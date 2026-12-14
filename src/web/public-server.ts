import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { Server } from 'node:http';
import { securityHeaders } from './security.js';
import { getAllowedOrigins } from './security.js';
import { friendlyErrorMessage } from '../personas/guard.js';
import { createPublicCors, createPublicOriginGuard } from './public-surface.js';
import { createNaghamRouter, getNaghamApiKeys } from './routes/nagham.routes.js';

let _publicServerRef: Server | null = null;
export function getPublicServerRef(): Server | null {
  return _publicServerRef;
}

const BODY_LIMIT = '256kb';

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
 */
export function startPublicServer(
  port = parseInt(process.env.HYSA_PUBLIC_PORT || '8788', 10),
  host = process.env.HYSA_PUBLIC_HOST || '127.0.0.1',
): Promise<void> {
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
