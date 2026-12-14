import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  normalizeAttachments,
  sanitizeAttachmentText,
} from '../src/web/controllers/chat.controller.js';

describe('sanitizeAttachmentText', () => {
  it('keeps short text intact', () => {
    assert.equal(sanitizeAttachmentText('hello world'), 'hello world');
  });

  it('returns empty string for empty input', () => {
    assert.equal(sanitizeAttachmentText(''), '');
    assert.equal(sanitizeAttachmentText('   '), '');
  });

  it('strips null bytes and binary control characters', () => {
    const result = sanitizeAttachmentText('a\u0000b\u0001c\x07d');
    assert.equal(result, 'abcd');
  });

  it('drops UI placeholder markers', () => {
    assert.equal(sanitizeAttachmentText('[Unsupported file: pdf]'), '');
    assert.equal(sanitizeAttachmentText('[Error reading file]'), '');
    assert.notEqual(sanitizeAttachmentText('[normal note]'), '');
  });

  it('truncates oversized text with a truncation note', () => {
    const big = 'x'.repeat(60_000);
    const result = sanitizeAttachmentText(big);
    assert.ok(result.length < 60_000);
    assert.ok(result.includes('[truncated: file was '));
    assert.ok(result.includes('chars]'));
  });
});

describe('normalizeAttachments', () => {
  it('returns empty array for empty input', () => {
    assert.deepEqual(normalizeAttachments(undefined), []);
    assert.deepEqual(normalizeAttachments([]), []);
  });

  it('sanitizes and truncates textContent', () => {
    const big = 'y'.repeat(50_000);
    const result = normalizeAttachments([
      { name: 'big.html', size: 50001, kind: 'text', textContent: big },
    ]);
    assert.ok(result[0].textContent.length < 50_000);
    assert.ok(result[0].textContent.includes('[truncated'));
  });

  it('drops placeholder textContent but keeps the attachment entry', () => {
    const result = normalizeAttachments([
      { name: 'doc.pdf', size: 100, kind: 'text', textContent: '[Unsupported file: pdf]' },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].textContent, '');
  });

  it('caps the number of attachments at 8', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      name: `f${i}.txt`,
      size: 10,
      kind: 'text' as const,
      textContent: `content ${i}`,
    }));
    const result = normalizeAttachments(many);
    assert.equal(result.length, 8);
  });

  it('infers kind and keeps image dataUrl intact', () => {
    const result = normalizeAttachments([
      { name: 'p.png', size: 100, type: 'image/png', dataUrl: 'data:image/png;base64,AAA' },
    ]);
    assert.equal(result[0].kind, 'image');
    assert.equal(result[0].dataUrl, 'data:image/png;base64,AAA');
  });
});