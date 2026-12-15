import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateImage } from '../src/ai/image-gen.js';

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_ENV: Record<string, string | undefined> = {};

function setEnv(entries: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(entries)) {
    ORIGINAL_ENV[key] = process.env[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('generateImage routed provider flow', () => {
  beforeEach(() => {
    setEnv({
      NINEROUTER_URL: 'https://9router.example.com/v1',
      NINEROUTER_API_KEY: 'nr-test-key',
      NINEROUTER_MODEL: 'gpt-image-1',
      HYSA_IMAGE_MODEL: 'test-image-model',
      HYSA_OPENAI_ROUTER_BASE_URL: undefined,
      HYSA_OPENAI_ROUTER_API_KEY: undefined,
      HYSA_OPENAI_ROUTER_MODEL: undefined,
    });
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    ORIGINAL_ENV[''] = undefined;
  });

  it('sends a REAL POST /images/generations to 9Router with bearer auth and an IMAGE model', async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    globalThis.fetch = async (input: any, init?: any) => {
      captured = { url: String(input), init: { ...init, body: JSON.parse(String(init?.body)) } };
      return makeJsonResponse(200, {
        data: [{ b64_json: 'aGVsbG8gd29ybGQ=' }],
      });
    };

    const result = await generateImage('a red dragon');

    assert.ok(captured, 'expected a fetch call');
    assert.equal(captured!.url, 'https://9router.example.com/v1/images/generations');
    assert.equal(captured!.init.method, 'POST');
    assert.equal(captured!.init.headers?.['Authorization'], 'Bearer nr-test-key');
    const body = captured!.init.body as any;
    assert.equal(body.model, 'test-image-model');
    assert.equal(body.prompt, 'a red dragon');
    assert.equal(body.n, 1);
    assert.equal(body.size, '1024x1024');
    assert.equal(result.imageDataUrl, 'data:image/png;base64,aGVsbG8gd29ybGQ=');
    assert.equal(result.imageUrl, result.imageDataUrl);
    assert.equal(result.provider, '9Router');
    assert.equal(result.model, 'test-image-model');
  });

  it('uses HYSA_IMAGE_MODEL override when present', async () => {
    setEnv({ HYSA_IMAGE_MODEL: 'flux' });
    let captured: { url: string; init: RequestInit } | null = null;
    globalThis.fetch = async (input: any, init?: any) => {
      captured = { url: String(input), init: { ...init, body: JSON.parse(String(init?.body)) } };
      return makeJsonResponse(200, { data: [{ b64_json: 'aGVsbG8=' }] });
    };
    await generateImage('test');
    assert.equal((captured!.init.body as any).model, 'flux');
  });

  it('NEVER sends the active chat text model (NINEROUTER_MODEL) to the image endpoint', async () => {
    // Simulate the exact production bug: NINEROUTER_MODEL is a chat text model
    // and no dedicated image model is configured.
    setEnv({ NINEROUTER_MODEL: 'oc/deepseek-v4-flash-free', HYSA_IMAGE_MODEL: undefined });
    let capturedBody: any = null;
    globalThis.fetch = async (input: any, init?: any) => {
      if (String(input).includes('/models/image')) {
        return makeJsonResponse(200, { data: [{ id: 'discovered-img-model' }] });
      }
      capturedBody = JSON.parse(String(init?.body));
      return makeJsonResponse(200, { data: [{ b64_json: 'aGVsbG8=' }] });
    };

    await generateImage('sunset');

    assert.ok(capturedBody, 'expected a body');
    assert.notEqual(capturedBody.model, 'oc/deepseek-v4-flash-free');
    assert.equal(capturedBody.model, 'discovered-img-model');
    assert.ok(!/deepseek/i.test(capturedBody.model), 'text chat model must never reach the image endpoint');
  });

  it('downloads item.url bytes and serves them as a data URL', async () => {
    const calls: string[] = [];
    globalThis.fetch = async (input: any, init?: any) => {
      calls.push(String(input));
      if (String(input).includes('/images/generations')) {
        return makeJsonResponse(200, { data: [{ url: 'https://cdn.example.com/img.png' }] });
      }
      return new Response(new Uint8Array(2000), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    };

    const result = await generateImage('portrait of a cat');

    assert.equal(calls[0], 'https://9router.example.com/v1/images/generations');
    assert.equal(calls[1], 'https://cdn.example.com/img.png');
    assert.ok(result.imageDataUrl?.startsWith('data:image/png;base64,'));
    assert.ok(result.imageDataUrl!.length > 30);
    assert.equal(result.provider, '9Router');
  });

  it('9Router is the ONLY backend — on failure returns a clean error with no fallback', async () => {
    const posts: string[] = [];
    const downloads: string[] = [];
    globalThis.fetch = async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes('/images/generations')) {
        posts.push(url);
        return makeJsonResponse(429, { error: { message: 'rate limited' } });
      }
      downloads.push(url);
      return new Response(new Uint8Array(2000), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    };

    // Even if an OpenAI Router is configured, it must NEVER be used.
    setEnv({
      HYSA_OPENAI_ROUTER_BASE_URL: 'https://oai.example.com/v1',
      HYSA_OPENAI_ROUTER_API_KEY: 'oai-key',
    });

    const result = await generateImage('sunset');

    // Only 9Router is contacted — no OpenAI Router fallback, no external provider.
    assert.deepEqual(posts, ['https://9router.example.com/v1/images/generations']);
    assert.equal(downloads.length, 0);
    assert.ok(!result.imageUrl && !result.imageDataUrl, 'no image URL should be returned on failure');
    assert.ok(result.error, 'should return a clean error');
    assert.equal(result.provider, undefined);
  });

  it('returns a strict error when 9Router is not configured', async () => {
    setEnv({ NINEROUTER_URL: undefined });
    globalThis.fetch = async () => { throw new Error('network should not be called'); };
    const result = await generateImage('sunset');
    assert.ok(result.error);
    assert.ok(!result.imageUrl && !result.imageDataUrl);
  });

  it('treats a failed item.url download as an error — never returns a raw remote URL', async () => {
    globalThis.fetch = async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes('/images/generations')) {
        return makeJsonResponse(200, { data: [{ url: 'https://cdn.example.com/img.png' }] });
      }
      return new Response('not an image', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    };

    const result = await generateImage('a blocked animal');

    assert.ok(!result.imageUrl && !result.imageDataUrl, 'no raw URL should be returned');
    assert.ok(result.error, 'should report the download failure');
  });

  it('rejects a pollinations URL even if an upstream proxy returns one (never hands it to the browser)', async () => {
    const calls: string[] = [];
    globalThis.fetch = async (input: any, init?: any) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/images/generations')) {
        // A misbehaving proxy returns a pollinations URL.
        return makeJsonResponse(200, { data: [{ url: 'https://image.pollinations.ai/prompt/sunset' }] });
      }
      return new Response(new Uint8Array(2000), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    };

    const result = await generateImage('sunset');

    // The pollinations URL is rejected at the wall — never fetched, never returned.
    assert.ok(!calls.some(u => u.includes('pollinations')), 'pollinations host must never be fetched');
    assert.ok(!result.imageUrl && !result.imageDataUrl, 'no pollinations image may be returned');
    assert.ok(result.error, 'should return a strict error, not a fallback URL');
  });

  it('returns a deterministic error object for an empty prompt without network calls', async () => {
    globalThis.fetch = async () => {
      throw new Error('network should not be called');
    };
    const result = await generateImage('   ');
    assert.equal(result.code, 'IMAGE_BAD_PAYLOAD');
    assert.ok(result.error);
    assert.equal(result.imageUrl, undefined);
    assert.equal(result.durationMs, 0);
  });
});