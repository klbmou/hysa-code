import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  MAX_SELF_CORRECT_ATTEMPTS,
  buildReflectionPrompt,
  runCorrectionLoop,
  syntaxCheck,
  validateGeneratedOutput,
  type CaseFile,
  type FetchResult,
} from '../scripts/lib/self-correction.js';

const GOOD_INDEX = `<!DOCTYPE html><html><body>
<div class="app" id="root"></div>
<script src="app.js"></script>
<script>
window.addEventListener('error', function (ev) {
  var o = document.createElement('div');
  o.id = 'hysa-error-overlay';
  document.body.appendChild(o);
  o.textContent = String(ev.message);
});
window.addEventListener('unhandledrejection', function (ev) { ev.preventDefault(); });
</script>
</body></html>`;

const GOOD_JS = 'const count = 0; function tick() { return count + 1; } document.getElementById("root").textContent = tick();';

const GOOD_FILES: CaseFile[] = [
  { name: 'index.html', content: GOOD_INDEX },
  { name: 'app.js', content: GOOD_JS },
];

const BROKEN_INDEX = `<!DOCTYPE html><html><body>
<div>static only</div>
</body></html>`.trim();

const BROKEN_JS = 'const = broken; function ( {';

const BROKEN_FILES: CaseFile[] = [
  { name: 'index.html', content: BROKEN_INDEX },
  { name: 'app.js', content: BROKEN_JS },
];

/** Minimal === FILE: extractor mirroring the protocol used by the benchmark. */
function extractProtocol(raw: string): CaseFile[] {
  const out: CaseFile[] = [];
  const lines = raw.split(/\r?\n/);
  let current: string | null = null;
  let acc: string[] = [];
  for (const line of lines) {
    const m = line.match(/^===\s*FILE\s*:\s*(.+?)\s*===\s*$/i);
    if (m) {
      if (current) out.push({ name: current, content: acc.join('\n') });
      current = m[1].trim();
      acc = [];
    } else if (current) {
      acc.push(line);
    }
  }
  if (current) out.push({ name: current, content: acc.join('\n') });
  return out;
}

describe('syntaxCheck', () => {
  it('accepts valid JavaScript', () => {
    const r = syntaxCheck('const x = 1; export default x;');
    assert.equal(r.ok, true);
  });

  it('flags broken syntax with a line number', () => {
    const r = syntaxCheck(BROKEN_JS);
    assert.equal(r.ok, false);
    assert.match(r.firstError, /line \d+/);
  });
});

describe('validateGeneratedOutput', () => {
  it('rejects an empty bundle', () => {
    const r = validateGeneratedOutput([]);
    assert.equal(r.ok, false);
    assert.ok(r.issues.some(i => /no files/i.test(i)));
  });

  it('catches an intentional error (missing error-boundary + broken JS)', () => {
    const r = validateGeneratedOutput(BROKEN_FILES);
    assert.equal(r.ok, false);
    const joined = r.issues.join('\n');
    assert.match(joined, /error boundary/i);
    assert.match(joined, /\bapp\.js\b/);
    assert.match(joined, /line \d+/);
  });

  it('passes a valid UI-bound bundle', () => {
    const r = validateGeneratedOutput(GOOD_FILES);
    assert.equal(r.ok, true);
    assert.deepEqual(r.issues, []);
  });
});

describe('buildReflectionPrompt', () => {
  it('reports the required fix marker, failures, and prior output', () => {
    const prompt = buildReflectionPrompt('previous === FILE: index.html === content', ['Missing error boundary', 'app.js: broken']);
    assert.match(prompt, /\[REFLECTION\/FIX REQUIRED\]/);
    assert.match(prompt, /Missing error boundary/);
    assert.match(prompt, /app\.js: broken/);
    assert.match(prompt, /previous === FILE: index\.html === content/);
  });

  it('truncates an oversized prior output', () => {
    const big = 'x'.repeat(40_000);
    const prompt = buildReflectionPrompt(big, ['issue']);
    assert.match(prompt, /truncated/);
    assert.ok(prompt.length < 26_000, 'reflect prompt stays bounded');
  });
});

describe('runCorrectionLoop', () => {
  const fetchFrom: Record<string, string> = {
    flawed: `=== FILE: index.html ===\n${BROKEN_INDEX}\n\n=== FILE: app.js ===\n${BROKEN_JS}\n`,
    good: `=== FILE: index.html ===\n${GOOD_INDEX}\n\n=== FILE: app.js ===\n${GOOD_JS}\n`,
  };

  it('catches an intentional error, feeds it back, and receives a corrected version', async () => {
    const calls: Array<string | undefined> = [];
    const result = await runCorrectionLoop({
      fetch: async (feedback?: string): Promise<FetchResult> => {
        calls.push(feedback);
        // First call: flawed. After REFLECTION feedback: corrected.
        return { raw: feedback ? fetchFrom.good : fetchFrom.flawed, live: null };
      },
      extract: extractProtocol,
      maxRetries: MAX_SELF_CORRECT_ATTEMPTS,
    });

    assert.equal(result.retriesCount, 1, 'exactly one correction cycle');
    assert.equal(calls.length, 2, 'generation fired twice (initial + correction)');
    assert.ok(calls[1], 'second attempt carries the reflection feedback');
    assert.match(calls[1]!, /\[REFLECTION\/FIX REQUIRED\]/);
    assert.match(calls[1]!, /previous/i);
    assert.match(result.raw, /GOOD_INDEX|app\.js/);
    assert.ok(result.files.length >= 2);
    assert.deepEqual(result.issues, []);
    assert.equal(result.history.length, 2);
    assert.equal(result.history[0].issues.length > 0, true);
  });

  it('does not retry when the first attempt passes', async () => {
    const calls: string[] = [];
    const result = await runCorrectionLoop({
      fetch: async (): Promise<FetchResult> => {
        calls.push('x');
        return { raw: fetchFrom.good };
      },
      extract: extractProtocol,
      maxRetries: MAX_SELF_CORRECT_ATTEMPTS,
    });
    assert.equal(result.retriesCount, 0);
    assert.equal(calls.length, 1);
  });

  it('caps retries at the maximum (3) when the model never fixes the code', async () => {
    const calls: string[] = [];
    const result = await runCorrectionLoop({
      fetch: async (): Promise<FetchResult> => {
        calls.push('x');
        return { raw: fetchFrom.flawed };
      },
      extract: extractProtocol,
      maxRetries: MAX_SELF_CORRECT_ATTEMPTS,
    });
    assert.equal(calls.length, MAX_SELF_CORRECT_ATTEMPTS + 1, 'initial + 3 retries = 4 generations');
    assert.equal(result.retriesCount, MAX_SELF_CORRECT_ATTEMPTS);
    assert.equal(result.issues.length > 0, true, 'exhaustion leaves unresolved issues');
  });
});