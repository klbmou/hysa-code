import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { RateLimiter } from '../src/web/rate-limiter.js';
import { securityHeaders, getClientIP, createOriginGuard, createEndpointBlocker, rateLimitResponse, createCorsMiddleware, createPublicAccessGuard, createLocalOnlyGuard, assertStartupSecurityConfig } from '../src/web/security.js';

// ── HTTP helper (same pattern as web-server-routes.test.ts) ──

function fetchJson(url: string, options?: { method?: string; body?: string; headers?: Record<string, string> }): Promise<{ status: number; headers: Record<string, string>; json: any; text?: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: options?.method || 'GET',
      headers: options?.headers || { 'Content-Type': 'application/json' },
    }, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      res.on('end', () => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          headers[k] = String(v);
        }
        let json: any;
        try { json = JSON.parse(data); } catch { json = null; }
        resolve({ status: res.statusCode || 0, headers, json, text: data });
      });
    });
    req.on('error', reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
}

function createTestServer(app: express.Express): Promise<{ server: http.Server; port: number; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number };
      resolve({ server, port: addr.port, baseUrl: `http://localhost:${addr.port}` });
    });
  });
}

// ─────────────────────────────────────────────────────────────
// 1. RateLimiter class unit tests
// ─────────────────────────────────────────────────────────────

describe('RateLimiter (unit)', () => {

  it('allows requests under the limit', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 5 });
    for (let i = 0; i < 5; i++) {
      const result = limiter.check('ip-test');
      assert.equal(result.allowed, true, `Request ${i} should be allowed`);
      assert.equal(result.retryAfter, 0);
    }
  });

  it('blocks requests over the limit and returns retryAfter', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 3 });
    for (let i = 0; i < 3; i++) limiter.check('ip-over');
    const result = limiter.check('ip-over');
    assert.equal(result.allowed, false);
    assert.ok(result.retryAfter > 0, `retryAfter should be > 0, got ${result.retryAfter}`);
    assert.ok(result.retryAfter <= 60, `retryAfter should be <= 60, got ${result.retryAfter}`);
  });

  it('tracks different keys independently', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 2 });
    assert.equal(limiter.check('ip-a').allowed, true);
    assert.equal(limiter.check('ip-b').allowed, true);
    assert.equal(limiter.check('ip-a').allowed, true);
    assert.equal(limiter.check('ip-b').allowed, true);
    assert.equal(limiter.check('ip-a').allowed, false);
    assert.equal(limiter.check('ip-b').allowed, false);
  });

  it('allows after window expires (single key)', () => {
    let now = 1000;
    const limiter = new RateLimiter({ windowMs: 1000, maxRequests: 1 }, () => now);
    assert.equal(limiter.check('ip-window').allowed, true);
    // Within the window the key stays limited.
    assert.equal(limiter.check('ip-window').allowed, false, 'Should still be limited inside the window');
    // After the window expires, the next check resets the bucket.
    now += 1001;
    assert.equal(limiter.check('ip-window').allowed, true, 'Should be allowed after the window expires');
  });

  it('clear resets all buckets', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 1 });
    limiter.check('ip-clear');
    limiter.clear();
    assert.equal(limiter.check('ip-clear').allowed, true);
  });

});

// ─────────────────────────────────────────────────────────────
// 2. Rate limit middleware integration
// ─────────────────────────────────────────────────────────────

describe('Rate limit middleware integration', () => {

  it('chat endpoint returns 429 after exceeding limit', async () => {
    const app = express();
    app.use(express.json());

    const chatLimiter = new RateLimiter({ windowMs: 600_000, maxRequests: 3 });
    app.post('/api/chat', (req, res, next) => {
      const result = chatLimiter.check(getClientIP(req));
      if (!result.allowed) return rateLimitResponse(res, result.retryAfter);
      next();
    }, (_req, res) => {
      res.json({ ok: true });
    });

    const { server, baseUrl } = await createTestServer(app);
    try {
      for (let i = 0; i < 4; i++) {
        const res = await fetchJson(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
        });
        if (i < 3) {
          assert.equal(res.status, 200, `Request ${i} should succeed, got ${res.status}`);
        } else {
          assert.equal(res.status, 429, `Request ${i} should be rate limited, got ${res.status}`);
          assert.equal(res.json.error, 'RATE_LIMITED');
          assert.equal(res.json.message, 'Too many requests. Please wait and try again.');
          assert.ok(res.json.retryAfter > 0);
          assert.ok(res.headers['retry-after'], 'Retry-After header should be set');
          assert.equal(res.headers['retry-after'], String(res.json.retryAfter));
        }
      }
    } finally {
      server.close();
    }
  });

  it('image proxy endpoint returns 429 after exceeding limit', async () => {
    const app = express();
    app.use(express.json());

    const proxyLimiter = new RateLimiter({ windowMs: 600_000, maxRequests: 2 });
    app.get('/api/image/proxy', (req, res, next) => {
      const result = proxyLimiter.check(getClientIP(req));
      if (!result.allowed) return rateLimitResponse(res, result.retryAfter);
      next();
    }, (_req, res) => {
      res.json({ ok: true });
    });

    const { server, baseUrl } = await createTestServer(app);
    try {
      for (let i = 0; i < 3; i++) {
        const res = await fetchJson(`${baseUrl}/api/image/proxy?prompt=cat`);
        if (i < 2) {
          assert.equal(res.status, 200, `Request ${i} should succeed, got ${res.status}`);
        } else {
          assert.equal(res.status, 429, `Request ${i} should be rate limited, got ${res.status}`);
          assert.equal(res.json.error, 'RATE_LIMITED');
          assert.ok(res.json.retryAfter > 0);
        }
      }
    } finally {
      server.close();
    }
  });

});

// ─────────────────────────────────────────────────────────────
// 3. Production endpoint blocking
// ─────────────────────────────────────────────────────────────

describe('Production endpoint blocking', () => {

  it('debug endpoint blocked in production without HYSA_ENABLE_DEBUG_API', async () => {
    const app = express();
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DEBUG_API', label: 'debug', isProduction: true });
    app.get('/api/debug/image', blocker, (_req, res) => res.json({ ok: true }));
    app.get('/api/debug/search', blocker, (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res1 = await fetchJson(`${baseUrl}/api/debug/image?prompt=cat`);
      assert.equal(res1.status, 403);
      assert.equal(res1.json.error, 'ENDPOINT_DISABLED');
      assert.ok(res1.json.message.includes('HYSA_ENABLE_DEBUG_API'));

      const res2 = await fetchJson(`${baseUrl}/api/debug/search?q=test`);
      assert.equal(res2.status, 403);
      assert.equal(res2.json.error, 'ENDPOINT_DISABLED');
    } finally {
      server.close();
    }
  });

  it('debug endpoint allowed in production when HYSA_ENABLE_DEBUG_API=true', async () => {
    const orig = process.env.HYSA_ENABLE_DEBUG_API;
    process.env.HYSA_ENABLE_DEBUG_API = 'true';

    const app = express();
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DEBUG_API', label: 'debug', isProduction: true });
    app.get('/api/debug/image', blocker, (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/debug/image?prompt=cat`);
      assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
      assert.equal(res.json.ok, true);
    } finally {
      server.close();
      process.env.HYSA_ENABLE_DEBUG_API = orig;
    }
  });

  it('/api/run blocked in production without HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', async () => {
    const app = express();
    app.use(express.json());
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous', isProduction: true });
    app.post('/api/run', blocker, (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'echo test' }),
      });
      assert.equal(res.status, 403);
      assert.equal(res.json.error, 'ENDPOINT_DISABLED');
      assert.ok(res.json.message.includes('HYSA_ENABLE_DANGEROUS_WEB_ACTIONS'));
    } finally {
      server.close();
    }
  });

  it('/api/yolo blocked in production without HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', async () => {
    const app = express();
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous', isProduction: true });
    app.get('/api/yolo', blocker, (_req, res) => res.json({ enabled: false }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/yolo`);
      assert.equal(res.status, 403);
      assert.equal(res.json.error, 'ENDPOINT_DISABLED');
    } finally {
      server.close();
    }
  });

  it('/api/run and /api/yolo are default-deny even in dev mode', async () => {
    const app = express();
    app.use(express.json());
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous', isProduction: false });
    app.post('/api/run', blocker, (_req, res) => res.json({ ok: true }));
    app.get('/api/yolo', blocker, (_req, res) => res.json({ enabled: false }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res1 = await fetchJson(`${baseUrl}/api/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'echo test' }),
      });
      assert.equal(res1.status, 403, 'Run endpoint must be disabled unless explicitly enabled');
      assert.equal(res1.json.error, 'ENDPOINT_DISABLED');

      const res2 = await fetchJson(`${baseUrl}/api/yolo`);
      assert.equal(res2.status, 403, 'YOLO endpoint must be disabled unless explicitly enabled');
      assert.equal(res2.json.error, 'ENDPOINT_DISABLED');
    } finally {
      server.close();
    }
  });

  it('/api/run and /api/yolo allow dev requests when HYSA_ENABLE_DANGEROUS_WEB_ACTIONS=true', async () => {
    const orig = process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS;
    process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS = 'true';

    const app = express();
    app.use(express.json());
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous', isProduction: false });
    app.post('/api/run', blocker, (_req, res) => res.json({ ok: true }));
    app.get('/api/yolo', blocker, (_req, res) => res.json({ enabled: false }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res1 = await fetchJson(`${baseUrl}/api/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'echo test' }),
      });
      assert.equal(res1.status, 200);

      const res2 = await fetchJson(`${baseUrl}/api/yolo`);
      assert.equal(res2.status, 200);
    } finally {
      server.close();
      if (orig === undefined) delete process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS;
      else process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS = orig;
    }
  });

  it('debug endpoint is default-deny even in dev mode', async () => {
    const orig = process.env.HYSA_ENABLE_DEBUG_API;
    delete process.env.HYSA_ENABLE_DEBUG_API;

    const app = express();
    const blocker = createEndpointBlocker({ envVar: 'HYSA_ENABLE_DEBUG_API', label: 'debug', isProduction: false });
    app.get('/api/debug/image', blocker, (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/debug/image?prompt=cat`);
      assert.equal(res.status, 403, 'Debug endpoint must be disabled unless explicitly enabled');
      assert.equal(res.json.error, 'ENDPOINT_DISABLED');
    } finally {
      server.close();
      if (orig !== undefined) process.env.HYSA_ENABLE_DEBUG_API = orig;
    }
  });

});

// ─────────────────────────────────────────────────────────────
// 4. Origin guard
// ─────────────────────────────────────────────────────────────

describe('Origin guard', () => {

  it('blocks unknown origins in production when HYSA_ALLOWED_ORIGINS is set', async () => {
    const app = express();
    app.use(createOriginGuard({ isProduction: true, allowedOrigins: 'https://example.com' }));
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/test`, {
        headers: { Origin: 'https://evil.com' },
      });
      assert.equal(res.status, 403);
      assert.equal(res.json.error, 'ORIGIN_NOT_ALLOWED');
    } finally {
      server.close();
    }
  });

  it('allows matching origins in production', async () => {
    const app = express();
    app.use(createOriginGuard({ isProduction: true, allowedOrigins: 'https://example.com' }));
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/test`, {
        headers: { Origin: 'https://example.com' },
      });
      assert.equal(res.status, 200);
    } finally {
      server.close();
    }
  });

  it('allows same-origin requests (no Origin header) in production', async () => {
    const app = express();
    app.use(createOriginGuard({ isProduction: true, allowedOrigins: 'https://example.com' }));
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/test`); // no Origin header
      assert.equal(res.status, 200);
    } finally {
      server.close();
    }
  });

  it('blocks unknown origins in dev mode too', async () => {
    const app = express();
    app.use(createOriginGuard({ isProduction: false, allowedOrigins: 'https://example.com' }));
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const bad = await fetchJson(`${baseUrl}/api/test`, {
        headers: { Origin: 'https://evil.com' },
      });
      assert.equal(bad.status, 403, 'Unknown origins must be rejected in every mode');
      assert.equal(bad.json.error, 'ORIGIN_NOT_ALLOWED');

      const good = await fetchJson(`${baseUrl}/api/test`, {
        headers: { Origin: 'https://example.com' },
      });
      assert.equal(good.status, 200);
    } finally {
      server.close();
    }
  });

  it('always allows the local UI origins', async () => {
    const app = express();
    app.use(createOriginGuard({ isProduction: true }));
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/test`, {
        headers: { Origin: 'http://localhost:8787' },
      });
      assert.equal(res.status, 200);
    } finally {
      server.close();
    }
  });

  it('supports multiple comma-separated allowed origins', async () => {
    const app = express();
    app.use(createOriginGuard({ isProduction: true, allowedOrigins: 'https://app1.com, https://app2.com' }));
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res1 = await fetchJson(`${baseUrl}/api/test`, { headers: { Origin: 'https://app1.com' } });
      assert.equal(res1.status, 200);

      const res2 = await fetchJson(`${baseUrl}/api/test`, { headers: { Origin: 'https://app2.com' } });
      assert.equal(res2.status, 200);

      const res3 = await fetchJson(`${baseUrl}/api/test`, { headers: { Origin: 'https://evil.com' } });
      assert.equal(res3.status, 403);
    } finally {
      server.close();
    }
  });

});

// ─────────────────────────────────────────────────────────────
// 5. Security headers
// ─────────────────────────────────────────────────────────────

describe('Security headers', () => {

  it('sets X-Content-Type-Options, Referrer-Policy, Permissions-Policy', async () => {
    const app = express();
    app.use(securityHeaders);
    app.get('/api/test', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await createTestServer(app);
    try {
      const res = await fetchJson(`${baseUrl}/api/test`);
      assert.equal(res.status, 200);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['referrer-policy'], 'no-referrer');
      assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
    } finally {
      server.close();
    }
  });

});

// ─────────────────────────────────────────────────────────────
// 6. getClientIP tests
// ─────────────────────────────────────────────────────────────

describe('getClientIP', () => {

  it('ignores spoofed x-forwarded-for unless HYSA_TRUST_PROXY is set', () => {
    const orig = process.env.HYSA_TRUST_PROXY;
    delete process.env.HYSA_TRUST_PROXY;
    try {
      const req = { headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.2' }, ip: '10.0.0.1', socket: { remoteAddress: '::1' } } as any;
      assert.equal(getClientIP(req), '::1');
    } finally {
      if (orig !== undefined) process.env.HYSA_TRUST_PROXY = orig;
    }
  });

  it('trusts x-forwarded-for when HYSA_TRUST_PROXY=true', () => {
    const orig = process.env.HYSA_TRUST_PROXY;
    process.env.HYSA_TRUST_PROXY = 'true';
    try {
      const req = { headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.2' }, ip: '10.0.0.1', socket: { remoteAddress: '::1' } } as any;
      // The rightmost hop is the one the trusted proxy appended; the leftmost
      // is client-controlled and must never be used.
      assert.equal(getClientIP(req), '198.51.100.2');
    } finally {
      if (orig === undefined) delete process.env.HYSA_TRUST_PROXY;
      else process.env.HYSA_TRUST_PROXY = orig;
    }
  });

  it('trusts CF-Connecting-IP only when the direct peer is loopback', () => {
    const localReq = { headers: { 'cf-connecting-ip': '203.0.113.9' }, socket: { remoteAddress: '::1' } } as any;
    assert.equal(getClientIP(localReq), '203.0.113.9');

    const remoteReq = { headers: { 'cf-connecting-ip': '203.0.113.9' }, socket: { remoteAddress: '198.51.100.4' } } as any;
    assert.equal(getClientIP(remoteReq), '198.51.100.4');
  });

  it('falls back to socket.remoteAddress before req.ip', () => {
    const req = { headers: {}, ip: '10.0.0.1', socket: { remoteAddress: '::1' } } as any;
    assert.equal(getClientIP(req), '::1');
  });

  it('falls back to req.ip when no socket peer', () => {
    const req = { headers: {}, ip: '10.0.0.1', socket: {} } as any;
    assert.equal(getClientIP(req), '10.0.0.1');
  });

  it('falls back to unknown when nothing available', () => {
    const req = { headers: {}, socket: {} } as any;
    assert.equal(getClientIP(req), 'unknown');
  });

});

// ─────────────────────────────────────────────────────────────
// 7. CORS, auth, host guard, startup fail-closed
// ─────────────────────────────────────────────────────────────

describe('CORS allowlist', () => {

  it('reflects allowed origins and sets Vary: Origin', () => {
    const req = { headers: { origin: 'http://localhost:8787' }, method: 'GET' } as any;
    const setHeaders: Record<string, string> = {};
    let nextCalled = false;
    const res = { setHeader: (k: string, v: string) => { setHeaders[k] = v; } } as any;
    createCorsMiddleware()(req, res, () => { nextCalled = true; });

    assert.equal(setHeaders['Access-Control-Allow-Origin'], 'http://localhost:8787');
    assert.equal(setHeaders['Vary'], 'Origin');
    assert.equal(setHeaders['Access-Control-Allow-Credentials'], 'true');
    assert.ok(nextCalled);
  });

  it('never reflects arbitrary origins', () => {
    const req = { headers: { origin: 'https://evil.com' }, method: 'GET' } as any;
    const setHeaders: Record<string, string> = {};
    let nextCalled = false;
    const res = { setHeader: (k: string, v: string) => { setHeaders[k] = v; } } as any;
    createCorsMiddleware()(req, res, () => { nextCalled = true; });

    assert.equal(setHeaders['Access-Control-Allow-Origin'], undefined);
    assert.ok(nextCalled, 'actual request is rejected later by the origin guard');
  });

  it('fails disallowed preflights closed', () => {
    const req = { headers: { origin: 'https://evil.com' }, method: 'OPTIONS' } as any;
    let status = 0;
    let body: any;
    let ended = false;
    const res = {
      setHeader: () => {},
      status: (s: number) => { status = s; return res; },
      json: (b: any) => { body = b; return res; },
      end: () => { ended = true; },
    } as any;
    createCorsMiddleware()(req, res, () => { throw new Error('should not call next'); });

    assert.equal(ended, false);
    assert.equal(status, 403);
    assert.equal(body.error, 'ORIGIN_NOT_ALLOWED');
  });

});

describe('Public access guard', () => {

  function remoteReq(headers: Record<string, string> = {}): any {
    return { headers, socket: { remoteAddress: '198.51.100.4' } };
  }

  it('blocks remote requests without a key in dev mode', () => {
    const origKey = process.env.HYSA_PUBLIC_API_KEY;
    const origUrl = process.env.HYSA_PUBLIC_URL;
    delete process.env.HYSA_PUBLIC_API_KEY;
    delete process.env.HYSA_PUBLIC_URL;
    try {
      let status = 0;
      const res = { status: (s: number) => { status = s; return res; }, json: () => res } as any;
      createPublicAccessGuard()(remoteReq(), res, () => { throw new Error('should not pass'); });
      assert.equal(status, 401);
    } finally {
      if (origKey !== undefined) process.env.HYSA_PUBLIC_API_KEY = origKey;
      if (origUrl !== undefined) process.env.HYSA_PUBLIC_URL = origUrl;
    }
  });

  it('allows remote requests with a valid x-api-key', () => {
    const origKey = process.env.HYSA_PUBLIC_API_KEY;
    const origUrl = process.env.HYSA_PUBLIC_URL;
    process.env.HYSA_PUBLIC_API_KEY = 'test-key-123';
    delete process.env.HYSA_PUBLIC_URL;
    try {
      let nextCalled = false;
      createPublicAccessGuard()(
        remoteReq({ 'x-api-key': 'test-key-123' }),
        {} as any,
        () => { nextCalled = true; },
      );
      assert.ok(nextCalled);
    } finally {
      if (origKey === undefined) delete process.env.HYSA_PUBLIC_API_KEY;
      else process.env.HYSA_PUBLIC_API_KEY = origKey;
      if (origUrl !== undefined) process.env.HYSA_PUBLIC_URL = origUrl;
    }
  });

  it('rejects keys supplied via query string (?api_key=)', () => {
    const origKey = process.env.HYSA_PUBLIC_API_KEY;
    process.env.HYSA_PUBLIC_API_KEY = 'test-key-123';
    try {
      let status = 0;
      const res = { status: (s: number) => { status = s; return res; }, json: () => res } as any;
      const req = { ...remoteReq(), query: { api_key: 'test-key-123' }, originalUrl: '/api/chat?api_key=test-key-123' };
      createPublicAccessGuard()(req, res, () => { throw new Error('should not pass'); });
      assert.equal(status, 401);
    } finally {
      if (origKey === undefined) delete process.env.HYSA_PUBLIC_API_KEY;
      else process.env.HYSA_PUBLIC_API_KEY = origKey;
    }
  });

  it('local-only guard rejects proxied requests even from loopback', () => {
    let status = 0;
    const res = { status: (s: number) => { status = s; return res; }, json: () => res } as any;
    const req = { headers: { 'x-forwarded-for': '203.0.113.1' }, socket: { remoteAddress: '127.0.0.1' }, originalUrl: '/api/config' };
    createLocalOnlyGuard()(req, res, () => { throw new Error('should not pass'); });
    assert.equal(status, 403);
  });

  it('startup fails closed in production without HYSA_PUBLIC_API_KEY', () => {
    const origEnv = process.env.NODE_ENV;
    const origKey = process.env.HYSA_PUBLIC_API_KEY;
    const origUrl = process.env.HYSA_PUBLIC_URL;
    process.env.NODE_ENV = 'production';
    delete process.env.HYSA_PUBLIC_API_KEY;
    delete process.env.HYSA_PUBLIC_URL;
    try {
      assert.throws(() => assertStartupSecurityConfig(), /HYSA_PUBLIC_API_KEY is required/);
    } finally {
      if (origEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = origEnv;
      if (origKey !== undefined) process.env.HYSA_PUBLIC_API_KEY = origKey;
      if (origUrl !== undefined) process.env.HYSA_PUBLIC_URL = origUrl;
    }
  });

  it('startup succeeds in production with a key configured', () => {
    const origEnv = process.env.NODE_ENV;
    const origKey = process.env.HYSA_PUBLIC_API_KEY;
    const origUrl = process.env.HYSA_PUBLIC_URL;
    process.env.NODE_ENV = 'production';
    process.env.HYSA_PUBLIC_API_KEY = 'test-key-123';
    delete process.env.HYSA_PUBLIC_URL;
    try {
      assert.doesNotThrow(() => assertStartupSecurityConfig());
    } finally {
      if (origEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = origEnv;
      if (origKey === undefined) delete process.env.HYSA_PUBLIC_API_KEY;
      else process.env.HYSA_PUBLIC_API_KEY = origKey;
      if (origUrl !== undefined) process.env.HYSA_PUBLIC_URL = origUrl;
    }
  });

});


describe('getClientIP never trusts the leftmost X-Forwarded-For hop', () => {
  it('uses the rightmost hop when HYSA_TRUST_PROXY is set', () => {
    const orig = process.env.HYSA_TRUST_PROXY;
    process.env.HYSA_TRUST_PROXY = 'true';
    try {
      const req = { headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.1' }, socket: { remoteAddress: '127.0.0.1' } } as any;
      assert.equal(getClientIP(req), '203.0.113.1');
    } finally {
      if (orig === undefined) delete process.env.HYSA_TRUST_PROXY;
      else process.env.HYSA_TRUST_PROXY = orig;
    }
  });

  it('prefers CF-Connecting-IP from a loopback peer over X-Forwarded-For', () => {
    const req = { headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '6.6.6.6' }, socket: { remoteAddress: '127.0.0.1' } } as any;
    assert.equal(getClientIP(req), '203.0.113.9');
  });
});
