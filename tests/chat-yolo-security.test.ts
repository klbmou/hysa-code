import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getYolo, setYolo } from '../src/utils/session.js';
import { resolveRequestYoloMode } from '../src/web/controllers/chat.controller.js';

describe('remote yoloMode hardening', () => {
  it('ignores client yoloMode on non-local/proxied requests and does not mutate global state', () => {
    setYolo(false);
    const req = { headers: { 'x-forwarded-for': '203.0.113.10' }, socket: { remoteAddress: '127.0.0.1' } } as any;
    const effective = resolveRequestYoloMode(req, true);
    assert.equal(effective, false);
    assert.equal(getYolo(), false);
    setYolo(false);
  });

  it('allows local requests to use request-scoped yolo without mutating global default', () => {
    setYolo(false);
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } } as any;
    const effective = resolveRequestYoloMode(req, true);
    assert.equal(effective, true);
    assert.equal(getYolo(), false);
    setYolo(false);
  });
});
