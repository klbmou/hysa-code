import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

function mkTmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'hysa-auth-http-')); }

async function listen(app: express.Express): Promise<{ server: http.Server; base: string }> {
  const server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as any;
  return { server, base: 'http://127.0.0.1:' + addr.port };
}
async function close(server: http.Server): Promise<void> {
  await new Promise<void>(r => server.close(() => r()));
}

async function j(method: string, url: string, opts: { body?: any; headers?: Record<string,string> } = {}) {
  const headers = { ...(opts.headers || {}) } as Record<string,string>;
  let body: string | undefined;
  if (opts.body !== undefined) { headers['content-type'] = headers['content-type'] || 'application/json'; body = JSON.stringify(opts.body); }
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  let data: any = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers, text };
}

test('HTTP auth isolation / CSRF / local-fallback', async (tctx) => {
  const dir = mkTmp();
  process.env.HYSA_USERS_DIR = dir;
  process.env.HYSA_REGISTRATION = 'open';
  delete process.env.HYSA_PUBLIC_URL;

  const { registerAuthRoutes, requireJson, isRealLocalRequest } = await import('../src/web/middleware/auth.ts');
  const { loadUserMemory, clearUserMemory, setUserMemoryEnabled } = await import('../src/auth/user-memory.ts');
  const { isValidUserId } = await import('../src/auth/user-store.ts');

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  registerAuthRoutes(app);

  const resolveScopedUserId = (req: any, res: any): string | null => {
    if (req.user) {
      if (!isValidUserId(req.user.id)) { res.status(401).json({ error: 'Authentication required' }); return null; }
      const param = typeof req.params.userId === 'string' ? req.params.userId : '';
      if (param && param !== req.user.id) { res.status(403).json({ error: 'Forbidden' }); return null; }
      return req.user.id;
    }
    if (isRealLocalRequest(req)) {
      const param = typeof req.params.userId === 'string' ? req.params.userId : '';
      if (param && param !== 'local') { res.status(403).json({ error: 'Forbidden' }); return null; }
      return 'local';
    }
    res.status(401).json({ error: 'Authentication required' }); return null;
  };
  const memoryUserId = (req: any, res: any): string | null => {
    if (req.user) { if (!isValidUserId(req.user.id)) { res.status(401).json({ error: 'Authentication required' }); return null; } return req.user.id; }
    if (isRealLocalRequest(req)) return 'local';
    res.status(401).json({ error: 'Authentication required' }); return null;
  };

  app.get('/api/memory', (req: any, res: any) => { const uid = memoryUserId(req,res); if(!uid) return; res.json(loadUserMemory(uid)); });
  app.patch('/api/memory', requireJson, (req: any, res: any) => { const uid = memoryUserId(req,res); if(!uid) return; if(typeof req.body?.enabled==='boolean') return res.json(setUserMemoryEnabled(uid, req.body.enabled)); res.json(loadUserMemory(uid)); });
  app.delete('/api/memory', requireJson, (req: any, res: any) => { const uid = memoryUserId(req,res); if(!uid) return; res.json(clearUserMemory(uid)); });
  app.get('/api/preferences/:userId', (req: any, res: any) => { const uid = resolveScopedUserId(req,res); if(!uid) return; res.json({ userId: uid, ok: true }); });
  app.post('/api/preferences/:userId', requireJson, (req: any, res: any) => { const uid = resolveScopedUserId(req,res); if(!uid) return; res.json({ userId: uid, ok: true, saved: true }); });

  const { server, base } = await listen(app);
  tctx.after(async () => { await close(server); });

  const reg = async (email: string, pw: string, name: string) => {
    const r = await j('POST', base + '/api/auth/register', { body: { email, password: pw, displayName: name } });
    assert.equal(r.status, 200);
    return { user: r.data.user, token: r.data.token as string, cookie: String(r.headers.get('set-cookie') || '') };
  };

  const a = await reg('a@example.com', 'password-a-123', 'Alice');
  const b = await reg('b@example.com', 'password-b-123', 'Bob');

  await tctx.test('A cannot read B preferences and B cannot write A preferences', async () => {
    const r1 = await j('GET', base + '/api/preferences/' + b.user.id, { headers: { Authorization: 'Bearer ' + a.token } });
    assert.equal(r1.status, 403);
    const r2 = await j('POST', base + '/api/preferences/' + a.user.id, { headers: { Authorization: 'Bearer ' + b.token }, body: { x: 1 } });
    assert.equal(r2.status, 403);
    const r3 = await j('GET', base + '/api/preferences/' + a.user.id, { headers: { Authorization: 'Bearer ' + a.token } });
    assert.equal(r3.status, 200);
    assert.equal(r3.data.userId, a.user.id);
  });

  await tctx.test('memory is isolated per user', async () => {
    // write via internal store by acting as each user through API shape: set enabled then clear to ensure files exist
    const m1 = await j('PATCH', base + '/api/memory', { headers: { Authorization: 'Bearer ' + a.token }, body: { enabled: true } });
    assert.equal(m1.status, 200);
    const m2 = await j('PATCH', base + '/api/memory', { headers: { Authorization: 'Bearer ' + b.token }, body: { enabled: true } });
    assert.equal(m2.status, 200);
    // seed facts directly
    const { mergeUserMemoryFacts, loadUserMemory } = await import('../src/auth/user-memory.ts');
    mergeUserMemoryFacts(a.user.id, ['likes TypeScript'], 'cli');
    mergeUserMemoryFacts(b.user.id, ['likes painting'], 'art');
    const ra = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + a.token } });
    const rb = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + b.token } });
    assert.deepEqual(ra.data.facts, ['likes TypeScript']);
    assert.deepEqual(rb.data.facts, ['likes painting']);
    assert.ok(!JSON.stringify(rb.data).includes('TypeScript'));
    // clear A does not affect B
    const del = await j('DELETE', base + '/api/memory', { headers: { Authorization: 'Bearer ' + a.token, 'content-type': 'application/json' }, body: {} });
    assert.equal(del.status, 200);
    const ra2 = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + a.token } });
    const rb2 = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + b.token } });
    assert.deepEqual(ra2.data.facts, []);
    assert.deepEqual(rb2.data.facts, ['likes painting']);
  });

  await tctx.test('unauthenticated remote/proxied gets 401, local real loopback fallback allowed', async () => {
    const r = await j('GET', base + '/api/memory', { headers: { 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(r.status, 401);
    const r2 = await j('GET', base + '/api/preferences/someone', { headers: { 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(r2.status, 401);
    // real loopback (no proxy headers) can use local scope only
    const local = await j('GET', base + '/api/preferences/local');
    assert.equal(local.status, 200);
    assert.equal(local.data.userId, 'local');
    const badLocal = await j('GET', base + '/api/preferences/other');
    assert.equal(badLocal.status, 403);
  });

  await tctx.test('invalid/expired/logged-out tokens -> 401', async () => {
    const bad = await j('GET', base + '/api/auth/me', { headers: { Authorization: 'Bearer not-a-real-token' } });
    assert.equal(bad.status, 200); // /me returns unauthenticated shape
    assert.equal(bad.data.authenticated, false);
    const memBad = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer not-a-real-token', 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(memBad.status, 401);
    // logout invalidates
    const r = await reg('c@example.com', 'password-c-123', 'Carol');
    const lo = await j('POST', base + '/api/auth/logout', { headers: { Authorization: 'Bearer ' + r.token, 'content-type': 'application/json' }, body: {} });
    assert.equal(lo.status, 200);
    const after = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + r.token, 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(after.status, 401);
  });

  await tctx.test('cookie-auth POST/PUT/DELETE require application/json', async () => {
    const r = await j('POST', base + '/api/auth/login', { headers: { 'content-type': 'text/plain' }, body: { email: 'a@example.com', password: 'password-a-123' } as any });
    // our helper forces json content-type; do manual fetch
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"email":"a@example.com","password":"password-a-123"}' });
    assert.equal(res.status, 415);
    const res2 = await fetch(base + '/api/memory', { method: 'DELETE', headers: { Authorization: 'Bearer ' + a.token } });
    assert.equal(res2.status, 415);
  });

  await tctx.test('userId in body/query is ignored for identity', async () => {
    // memory endpoint has no userId param; uses session. pass foreign userId in body - should still act on A.
    const r = await j('PATCH', base + '/api/memory', { headers: { Authorization: 'Bearer ' + a.token }, body: { enabled: false, userId: b.user.id } });
    assert.equal(r.status, 200);
    const ra = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + a.token } });
    const rb = await j('GET', base + '/api/memory', { headers: { Authorization: 'Bearer ' + b.token } });
    assert.equal(ra.data.enabled, false);
    assert.equal(rb.data.enabled, true); // B unaffected
  });
});
