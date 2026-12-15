import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleImagineRequest } from '../src/web/controllers/chat.controller.js';

// The old handleImageGen/handleImageProxy Pollinations entry points are gone:
// image generation is 9Router-only (src/ai/image-gen.ts), reached through
// /imagine in chat or /api/image/generate. These tests pin the chat contract.
const ORIGINAL_FETCH = globalThis.fetch;
const ENV_KEYS = ['NINEROUTER_URL', 'NINEROUTER_API_KEY', 'HYSA_IMAGE_MODEL'] as const;
const SAVED: Record<string, string | undefined> = {};

describe('imagine request contract', () => {
  beforeEach(() => {
    for (const k of ENV_KEYS) SAVED[k] = process.env[k];
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    for (const k of ENV_KEYS) {
      if (SAVED[k] === undefined) delete process.env[k];
      else process.env[k] = SAVED[k];
    }
  });

  it('is not triggered by a normal message', async () => {
    assert.equal(await handleImagineRequest('cat'), null);
    assert.equal(await handleImagineRequest(''), null);
    assert.equal(await handleImagineRequest('please imagine a cat'), null);
  });

  it('never throws: always returns an image or a friendly error', async () => {
    process.env.NINEROUTER_URL = 'http://127.0.0.1:1';
    const result = await handleImagineRequest('/imagine a red apple');
    assert.ok(result);
    assert.ok(result!.imageUrl || result!.error);
    assert.ok(!/Error:|stack|ECONNREFUSED/i.test(result!.error || ''));
  });

  it('rejects an empty prompt with a friendly message', async () => {
    const result = await handleImagineRequest('/imagine    ');
    assert.ok(result);
    assert.equal(result!.code, 'IMAGE_BAD_PAYLOAD');
    assert.ok(/[\u0600-\u06FF]/.test(result!.error || ''));
  });

  it('accepts multi-line prompts after /imagine', async () => {
    process.env.NINEROUTER_URL = 'http://127.0.0.1:1';
    const result = await handleImagineRequest('/imagine a red apple\non a wooden table');
    assert.ok(result);
    assert.notEqual(result!.code, 'IMAGE_BAD_PAYLOAD');
  });
});
