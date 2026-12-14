import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  askNaghamEndpoint,
  naghamFriendlyError,
  NAGHAM_CHAT_ENDPOINT,
  NAGHAM_OFFLINE_MESSAGE,
  NAGHAM_EMPTY_MESSAGE,
} from '../web/src/lib/nagham-endpoint.js';

interface Captured {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(responder: (url: string, init?: RequestInit) => Response | Promise<Response>, captured: Captured[]): typeof fetch {
  return (async (input: any, init?: RequestInit) => {
    captured.push({ url: String(input), init });
    return responder(String(input), init);
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('Nagham browser client', () => {
  it('posts to the isolated /api/nagham/chat endpoint, never /api/chat', async () => {
    const captured: Captured[] = [];
    const text = await askNaghamEndpoint('مرحبا', {
      fetchImpl: fakeFetch(() => jsonResponse({ ok: true, message: 'أهلًا بك', requestId: 'abc' }), captured),
    });

    assert.equal(text, 'أهلًا بك');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, NAGHAM_CHAT_ENDPOINT);
    assert.equal(captured[0].url, '/api/nagham/chat');
    assert.ok(!captured[0].url.includes('/api/chat'));
    assert.equal(captured[0].init?.method, 'POST');
  });

  it('never sends a system prompt, app field, or API key from the browser', async () => {
    const captured: Captured[] = [];
    await askNaghamEndpoint('hi', {
      fetchImpl: fakeFetch(() => jsonResponse({ ok: true, message: 'ok' }), captured),
    });

    const body = JSON.parse(String(captured[0].init?.body));
    assert.deepEqual(body, { messages: [{ role: 'user', content: 'hi' }] });
    assert.equal('systemPrompt' in body, false);
    assert.equal('app' in body, false);

    const headers = (captured[0].init?.headers || {}) as Record<string, string>;
    assert.deepEqual(Object.keys(headers), ['Content-Type']);
    assert.ok(!JSON.stringify(headers).toLowerCase().includes('api-key'));
    assert.ok(!JSON.stringify(headers).toLowerCase().includes('authorization'));
  });

  it('surfaces the friendly Arabic message and request id on API errors', async () => {
    const friendly = 'الخدمة غير متاحة مؤقتًا. جرّب بعد قليل.';
    await assert.rejects(
      () => askNaghamEndpoint('hi', {
        fetchImpl: fakeFetch(() => jsonResponse({ ok: false, error: 'NAGHAM_PROVIDER_DOWN', message: friendly, requestId: 'r42' }, 503), []),
      }),
      (err: Error) => {
        assert.ok(err.message.includes(friendly));
        assert.ok(err.message.includes('r42'));
        assert.ok(!/NAGHAM_PROVIDER_DOWN|503|stack|9router/i.test(err.message));
        return true;
      },
    );
  });

  it('maps known statuses when no message is provided', () => {
    assert.ok(naghamFriendlyError(401, null).includes('المفتاح'));
    assert.ok(naghamFriendlyError(429, null).includes('طلبات كثيرة'));
    assert.ok(naghamFriendlyError(503, null).includes('غير متاحة'));
    assert.ok(naghamFriendlyError(500, { message: 'الخدمة غير متاحة مؤقتًا.', requestId: 'x1' }).includes('x1'));
  });

  it('treats a Cloudflare HTML error page (530/1033) as offline, not as a persona error', async () => {
    const html = '<!DOCTYPE html><html><body>Error 1033: Cloudflare Tunnel error</body></html>';
    await assert.rejects(
      () => askNaghamEndpoint('hi', {
        fetchImpl: fakeFetch(() => new Response(html, { status: 530, headers: { 'Content-Type': 'text/html' } }), []),
      }),
      (err: Error) => {
        assert.equal(err.message, NAGHAM_OFFLINE_MESSAGE);
        assert.ok(!/1033|Cloudflare|530/i.test(err.message));
        return true;
      },
    );
  });

  it('treats a network failure as offline', async () => {
    await assert.rejects(
      () => askNaghamEndpoint('hi', {
        fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch,
      }),
      (err: Error) => {
        assert.equal(err.message, NAGHAM_OFFLINE_MESSAGE);
        return true;
      },
    );
  });

  it('treats an empty 200 reply as a retry message', async () => {
    await assert.rejects(
      () => askNaghamEndpoint('hi', { fetchImpl: fakeFetch(() => jsonResponse({ ok: true, message: '   ' }), []) }),
      (err: Error) => {
        assert.equal(err.message, NAGHAM_EMPTY_MESSAGE);
        return true;
      },
    );
  });

  it('the Nagham companion client no longer calls /api/chat', () => {
    const clientPath = join(process.cwd(), 'web', 'src', 'lib', 'nagham.ts');
    assert.ok(existsSync(clientPath), 'nagham client must exist in the repo');
    const source = readFileSync(clientPath, 'utf-8');
    assert.ok(source.includes('askNaghamEndpoint'), 'client must use the isolated endpoint helper');
    assert.ok(!/fetch\(\s*['"`]\/api\/chat['"`]/.test(source), 'client must not call /api/chat');
    assert.ok(!/app:\s*['"]nagham['"]/.test(source), 'client must not pass an app field');
  });
});
