import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWebServer, getServerRef } from '../src/web/server.js';

const PORT = 9013;

function postRaw(path: string, body: string, contentType = 'application/json'): Promise<Response> {
  return fetch(`http://localhost:${PORT}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  });
}

before(async () => {
  await startWebServer(PORT);
});

after(async () => {
  const server = getServerRef();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('oversized JSON bodies return a JSON 413, not an HTML stack', async () => {
  const huge = 'x'.repeat(1_200_000);
  const res = await postRaw('/api/preferences/error-handler-test', JSON.stringify({ blob: huge }));
  assert.equal(res.status, 413);
  const type = res.headers.get('content-type') || '';
  assert.ok(type.includes('application/json'), `expected JSON, got ${type}`);
  const json = await res.json() as any;
  assert.equal(json.error, 'PAYLOAD_TOO_LARGE');
  assert.ok(!/at\s+.+\(.+:\d+:\d+\)/.test(JSON.stringify(json)), 'must not leak a stack trace');
});

test('invalid JSON returns a JSON 400, not an HTML stack', async () => {
  const res = await postRaw('/api/preferences/error-handler-test', '{"broken": ');
  assert.equal(res.status, 400);
  const type = res.headers.get('content-type') || '';
  assert.ok(type.includes('application/json'), `expected JSON, got ${type}`);
  const json = await res.json() as any;
  assert.equal(json.error, 'INVALID_JSON');
});

test('unmatched API routes return JSON 404', async () => {
  const res = await fetch(`http://localhost:${PORT}/api/definitely-not-a-route`);
  assert.equal(res.status, 404);
  const json = await res.json() as any;
  assert.equal(json.ok, false);
  assert.equal(json.error, 'API route not found');
});
