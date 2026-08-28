import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createCorsMiddleware, createOriginGuard, createPublicAccessGuard } from '../src/web/security.js';

describe('Web Chat API Integration', () => {
  it('CORS middleware sets proper headers on OPTIONS', () => {
    const req = { headers: { origin: 'https://example.com' }, method: 'OPTIONS' } as any;
    const setHeaders: Record<string, string> = {};
    let ended = false;
    let nextCalled = false;
    const res = {
      setHeader: (k: string, v: string) => { setHeaders[k] = v; },
      status: () => res,
      end: () => { ended = true; },
    } as any;
    const next = () => { nextCalled = true; };

    createCorsMiddleware()(req, res, next);

    assert.strictEqual(setHeaders['Access-Control-Allow-Origin'], 'https://example.com');
    assert.ok(setHeaders['Access-Control-Allow-Methods'].includes('GET'));
    assert.ok(setHeaders['Access-Control-Allow-Headers'].includes('x-api-key'));
    assert.strictEqual(setHeaders['Access-Control-Allow-Credentials'], 'true');
    assert.ok(ended, 'OPTIONS should call end()');
    assert.ok(!nextCalled, 'OPTIONS should not call next()');
  });

  it('CORS passes through non-OPTIONS requests', () => {
    const req = { headers: { origin: 'https://example.com' }, method: 'POST' } as any;
    const setHeaders: Record<string, string> = {};
    let nextCalled = false;
    const res = { setHeader: (k: string, v: string) => { setHeaders[k] = v; } } as any;
    const next = () => { nextCalled = true; };

    createCorsMiddleware()(req, res, next);
    assert.ok(nextCalled, 'POST should call next()');
    assert.strictEqual(setHeaders['Access-Control-Allow-Origin'], 'https://example.com');
  });

  it('Origin guard passes in non-production mode', () => {
    const req = { headers: { origin: 'https://evil.com' } } as any;
    let nextCalled = false;
    createOriginGuard({ isProduction: false })(req, {} as any, () => { nextCalled = true; });
    assert.ok(nextCalled);
  });

  it('Public access guard passes without env key set', () => {
    const orig = process.env.HYSA_PUBLIC_API_KEY;
    delete process.env.HYSA_PUBLIC_API_KEY;
    let nextCalled = false;
    createPublicAccessGuard()({} as any, {} as any, () => { nextCalled = true; });
    assert.ok(nextCalled);
    if (orig) process.env.HYSA_PUBLIC_API_KEY = orig;
  });

  it('Version module exports correctly', async () => {
    const mod = await import('../src/web/server.js');
    assert.strictEqual(mod.HYSA_VERSION, '1.1.0');
    assert.ok(typeof mod.startWebServer === 'function');
  });
});

