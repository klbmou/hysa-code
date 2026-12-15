import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createCorsMiddleware, createOriginGuard, createPublicAccessGuard } from '../src/web/security.js';

describe('Web Chat API Integration', () => {
  it('CORS middleware sets allowlist headers on OPTIONS', () => {
    const req = { headers: { origin: 'http://localhost:8787' }, method: 'OPTIONS' } as any;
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

    assert.strictEqual(setHeaders['Access-Control-Allow-Origin'], 'http://localhost:8787');
    assert.strictEqual(setHeaders['Vary'], 'Origin');
    assert.ok(setHeaders['Access-Control-Allow-Methods'].includes('GET'));
    assert.ok(setHeaders['Access-Control-Allow-Headers'].includes('x-api-key'));
    assert.strictEqual(setHeaders['Access-Control-Allow-Credentials'], 'true');
    assert.ok(ended, 'OPTIONS should call end()');
    assert.ok(!nextCalled, 'OPTIONS should not call next()');
  });

  it('CORS never reflects an origin outside the allowlist', () => {
    const req = { headers: { origin: 'https://evil.com' }, method: 'POST' } as any;
    const setHeaders: Record<string, string> = {};
    let nextCalled = false;
    const res = { setHeader: (k: string, v: string) => { setHeaders[k] = v; } } as any;
    const next = () => { nextCalled = true; };

    createCorsMiddleware()(req, res, next);
    assert.ok(nextCalled, 'POST passes through to the origin guard');
    assert.strictEqual(setHeaders['Access-Control-Allow-Origin'], undefined);
  });

  it('Origin guard rejects unknown origins in every mode', () => {
    const req = { headers: { origin: 'https://evil.com' } } as any;
    let status = 0;
    const res = { status: (s: number) => { status = s; return res; }, json: () => res } as any;
    createOriginGuard({ isProduction: false })(req, res, () => {});
    assert.strictEqual(status, 403);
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
    assert.strictEqual(mod.HYSA_VERSION, '2.0.4');
    assert.ok(typeof mod.startWebServer === 'function');
  });
});

