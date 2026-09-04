import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleImageGen, detectImageGenRequest, buildImagePromptWithReference } from '../src/web/controllers/chat.controller.js';

describe('image generation', () => {
  it('handleImageGen is a function', () => {
    assert.equal(typeof handleImageGen, 'function');
  });

  it('handleImageGen returns a Promise resolving to a routed image result', () => {
    const result = handleImageGen('');
    assert.ok(result instanceof Promise);
  });

  it('handleImageGen with an empty prompt returns a deterministic error (no imageUrl, no network)', async () => {
    const result = await handleImageGen('');
    assert.ok(typeof result === 'object');
    assert.ok('error' in result);
    assert.equal(result.imageUrl, undefined);
    assert.equal(result.imageDataUrl, undefined);
  });

  it('handleImageGen result exposes the routed provider fields (shape contract for the web UI)', async () => {
    const result = await handleImageGen('');
    const keys = Object.keys(result).sort();
    // The web UI consumes imageUrl / imageDataUrl / error — the shape must stay stable.
    assert.ok(['imageUrl', 'imageDataUrl', 'error', 'model', 'provider'].every(k => k in result));
    assert.deepEqual(keys, ['error', 'imageDataUrl', 'imageUrl', 'model', 'provider'].sort());
  });
});

describe('image generation intent detection', () => {
  it('detects explicit /imagine prefix', () => {
    const r = detectImageGenRequest('/imagine a red dragon');
    assert.ok(r);
    assert.equal(r!.source, 'imagine');
    assert.equal(r!.prompt, 'a red dragon');
  });

  it('detects template style prompt from drawer (the bug case)', () => {
    const r = detectImageGenRequest('a striking black and white fine-art photograph of my dog');
    assert.ok(r);
    assert.equal(r!.source, 'template');
  });

  it('detects article-less style-of-subject prompt', () => {
    const r = detectImageGenRequest('pixel art of mario');
    assert.ok(r);
    assert.equal(r!.source, 'template');
  });

  it('detects natural language generation verb', () => {
    const r = detectImageGenRequest('generate an image of a beach sunset');
    assert.ok(r);
    assert.equal(r!.source, 'natural');
  });

  it('does NOT hijack an explanation question about an art style', () => {
    assert.equal(detectImageGenRequest('can you explain what a watercolor painting is in art history?'), null);
    assert.equal(detectImageGenRequest('what is watercolor painting?'), null);
  });

  it('does NOT hijack ordinary chat', () => {
    assert.equal(detectImageGenRequest('How do I fix this bug?'), null);
    assert.equal(detectImageGenRequest('summarize the attached document'), null);
  });

  it('detects image modification requests (replying to a generated image)', () => {
    const res = detectImageGenRequest('change the colors to dark mode and make it more vibrant');
    assert.ok(res);
    assert.equal(res!.source, 'natural');
  });

  it('detects regeneration requests when replying to an image', () => {
    const res = detectImageGenRequest('regenerate the image with better lighting');
    assert.ok(res);
  });

  it('does NOT hijack questions containing modification verbs', () => {
    assert.equal(detectImageGenRequest('can you explain how to change the colors in CSS?'), null);
    assert.equal(detectImageGenRequest('how do I make it darker in my photo editor?'), null);
  });

  it('detects Arabic natural-language image requests and routes to the generator', () => {
    const cases = [
      'أنشئ صورة لغروب الشمس',
      'ارسم لي صورة قطة',
      'من فضلك ارسم صورة لشاطئ',
      'أرجوك أنشئ صورة لمنظر طبيعي جميل',
    ];
    for (const c of cases) {
      const r = detectImageGenRequest(c);
      assert.ok(r, `should detect Arabic image request: "${c}"`);
      assert.equal(r!.source, 'natural');
    }
  });

  it('does NOT hijack Arabic explanation questions about images', () => {
    assert.equal(detectImageGenRequest('ما هي الصورة الفنية؟'), null);
    assert.equal(detectImageGenRequest('كيف أنشئ صورة في برنامج وورد؟'), null);
  });

  it('buildImagePromptWithReference appends reference base hint only when ref present', () => {
    assert.ok(buildImagePromptWithReference('a black and white photo', true).includes('reference photo'));
    assert.ok(!buildImagePromptWithReference('x', false).includes('reference photo'));
  });
});

