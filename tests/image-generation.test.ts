import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleImageGen } from '../src/web/controllers/chat.controller.js';

const ORIGINAL_FETCH = globalThis.fetch;

describe('image generation (handleImageGen)', () => {
  let fetchedUrls: string[] = [];

  beforeEach(() => {
    fetchedUrls = [];
    globalThis.fetch = (async (input: any) => {
      fetchedUrls.push(String(input));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it('is a function', () => {
    assert.equal(typeof handleImageGen, 'function');
  });

  it('returns a Pollinations image URL for a prompt', async () => {
    const result = await handleImageGen('cat');
    assert.ok(result.imageUrl);
    assert.ok(result.imageUrl!.startsWith('https://image.pollinations.ai/prompt/cat'));
  });

  it('URL-encodes special characters', async () => {
    const result = await handleImageGen('cat & dog');
    assert.ok(result.imageUrl!.includes('cat%20%26%20dog'));
  });

  it('encodes Arabic prompts', async () => {
    const result = await handleImageGen('قطة');
    assert.ok(result.imageUrl!.includes('%D9%82%D8%B7%D8%A9'));
  });

  it('still returns the URL when the HEAD probe fails', async () => {
    globalThis.fetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    const result = await handleImageGen('any prompt');
    assert.ok(result.imageUrl);
    assert.ok(result.imageUrl!.startsWith('https://image.pollinations.ai/prompt/'));
  });

  it('probes the generated URL with HEAD', async () => {
    await handleImageGen('probe me');
    assert.equal(fetchedUrls.length, 1);
    assert.ok(fetchedUrls[0].includes('probe%20me'));
  });
});
