import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNaghamStreamSanitizer,
  createAbortLifecycle,
  streamNaghamReply,
  STREAM_OPENER_BUFFER,
} from '../src/web/controllers/nagham.controller.js';
import type { AIClient } from '../src/ai/types.js';

describe('Nagham stream sanitizer', () => {
  it('preserves leading spaces and whitespace-only tokens', () => {
    const s = createNaghamStreamSanitizer();
    let out = '';
    for (const token of ['hello', ' world', ' ', '\n', 'again']) {
      const step = s.push(token);
      out += step.emit ?? '';
    }
    out += s.finish().emit ?? '';
    assert.equal(out, 'hello world \nagain');
  });

  it('strips a stock opener once after buffering the prefix', () => {
    const s = createNaghamStreamSanitizer();
    let out = '';
    for (const token of [' Of course', ', that works', ' and more']) {
      out += s.push(token).emit ?? '';
    }
    out += s.finish().emit ?? '';
    assert.ok(!/Of course/i.test(out), `opener leaked: ${JSON.stringify(out)}`);
    assert.ok(out.includes('that works'));
    assert.ok(out.includes(' and more'), 'later tokens are not trimmed');
  });

  it('preserves a leading space after the opener is stripped', () => {
    const s = createNaghamStreamSanitizer();
    const first = s.push('Certainly! The answer is 42 and here is more text to pass the buffer');
    assert.ok(first.emit);
    assert.ok(!first.emit!.startsWith('Certainly'));
  });

  it('never emits the EMPTY_REPLY text mid-stream', () => {
    const s = createNaghamStreamSanitizer();
    for (const token of [' ', '\n', '   ', '\t']) {
      const step = s.push(token);
      assert.ok(!/لم يصلني رد/.test(step.emit ?? ''), 'must not emit the empty-reply message mid-stream');
    }
  });

  it('does not flag a normal Arabic reply containing 500', () => {
    const s = createNaghamStreamSanitizer();
    const text = 'هذا المنتج سعره 500 دج ويمكن الدفع عند الاستلام. شكرًا لسؤالك عن التفاصيل.';
    let out = '';
    let stopped = false;
    for (const token of [text.slice(0, 20), text.slice(20, 45), text.slice(45)]) {
      const step = s.push(token);
      if (step.stop) stopped = true;
      out += step.emit ?? '';
    }
    out += s.finish().emit ?? '';
    assert.equal(stopped, false);
    assert.equal(out, text);
  });

  it('stops on a genuine leak in the accumulated text', () => {
    const s = createNaghamStreamSanitizer();
    let stopped = false;
    for (const token of ['x'.repeat(STREAM_OPENER_BUFFER), ' Error: boom', '\n    at handler (C:\\app\\x.ts:1:2)']) {
      const step = s.push(token);
      if (step.stop) { stopped = true; break; }
    }
    assert.equal(stopped, true);
    assert.equal(s.stopped, true);
  });

  it('buffers short streams until finish', () => {
    const s = createNaghamStreamSanitizer();
    const step = s.push('hi');
    assert.equal(step.emit, undefined);
    assert.equal(s.finish().emit, 'hi');
  });
});

describe('abort lifecycle', () => {
  it('propagates an external abort', () => {
    const external = new AbortController();
    const lifecycle = createAbortLifecycle(external.signal, 60_000);
    assert.equal(lifecycle.signal.aborted, false);
    external.abort();
    assert.equal(lifecycle.signal.aborted, true);
    lifecycle.dispose();
  });

  it('aborts on timeout and dispose clears the timer', async () => {
    const lifecycle = createAbortLifecycle(undefined, 20);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(lifecycle.signal.aborted, true);
    lifecycle.dispose();

    const kept = createAbortLifecycle(undefined, 20);
    kept.dispose();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(kept.signal.aborted, false);
  });

  it('is already aborted when the external signal was aborted', () => {
    const external = new AbortController();
    external.abort();
    const lifecycle = createAbortLifecycle(external.signal, 60_000);
    assert.equal(lifecycle.signal.aborted, true);
    lifecycle.dispose();
  });
});

describe('streamNaghamReply lifecycle', () => {
  function fakeRes() {
    const writes: string[] = [];
    return {
      writes,
      res: {
        write: (chunk: string) => { writes.push(String(chunk)); return true; },
      } as any,
    };
  }

  it('client disconnect aborts the upstream and releases the gate after it settles', async () => {
    const { writes, res } = fakeRes();
    const disconnect = new AbortController();
    let upstreamSawAbort = false;
    let releaseCalled = 0;
    let settled = false;

    const fakeClient: AIClient = {
      async sendMessage() { throw new Error('unused'); },
      async sendMessageStream(_messages, _system, _onEvent, signal) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => { upstreamSawAbort = true; resolve(); }, { once: true });
          setTimeout(resolve, 5000).unref?.();
        });
        settled = true;
        throw new Error('aborted');
      },
    };

    const pending = streamNaghamReply(
      { message: 'hi' },
      res,
      undefined,
      () => { releaseCalled++; assert.equal(settled, true, 'gate must be released only after the upstream settled'); },
      disconnect.signal,
      () => fakeClient,
    );

    setTimeout(() => disconnect.abort(), 50);
    await pending;

    assert.equal(upstreamSawAbort, true);
    assert.equal(releaseCalled, 1);
    const payload = writes.join('');
    assert.ok(payload.includes('event: error'), 'a safe error event is written');
    assert.ok(!/stack|Error:|9router/i.test(payload.replace(/"error":"NAGHAM_[A-Z_]+"/g, '')), 'no raw error leaks');
  });
});
