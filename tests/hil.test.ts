import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  HIL_TAG,
  HIL_VERSION,
  isHilPlan,
  type HilPlan,
} from '../src/hil/hil-schema.js';
import {
  HIL_MARKER,
  HIL_SYSTEM_DIRECTIVE,
  extractHilBlock,
  hilReflectionPrompt,
  parseHil,
  validateHil,
} from '../src/hil/hil-validator.js';
import {
  MAX_SELF_CORRECT_ATTEMPTS,
  buildReflectionPrompt,
  runCorrectionLoop,
} from '../scripts/lib/self-correction.js';

// ── helpers ───────────────────────────────────────────────────────────────

function validPlan(overrides?: Partial<HilPlan>): HilPlan {
  return {
    version: HIL_VERSION,
    intent: { summary: 'Build a quadtree canvas', goal: 'build', audience: 'students' },
    blueprint: {
      components: [
        { id: 'entry', asset: 'index.html', purpose: 'App shell', dependencies: [] },
        { id: 'engine', asset: 'app.js', purpose: 'Quadtree + physics + renderer' },
      ],
      dataModel: ['Quadtree node { bounds, point[], children[] }'],
      ui: ['<canvas id="c"> rendering root'],
    },
    safetyAndConstraints: [
      { rule: 'No blank screen on first frame', forbidden: ['setTimeout(() => draw()'], reason: 'immediate feedback' },
    ],
    executionPlan: [
      { step: 1, action: 'Build index.html shell', files: ['index.html'], success: 'DOM loads, canvas rendered' },
      { step: 2, action: 'Implement quadtree engine', files: ['app.js'], success: 'frame rendered at 60fps' },
    ],
    ...overrides,
  };
}

const VALID_HIL_JSON = JSON.stringify(validPlan(), null, 2);

function modelOutput(hilJson: string, files = ''): string {
  let body = '';
  if (files) {
    body += '\n=== FILE: index.html ===\n```html\n<!doctype html><body></body>\n```\n=== FILE: app.js ===\n```js\nconsole.log("ok");\n```\n';
  }
  return `My response:\n<hysa-hil>\n${hilJson}\n</hysa-hil>\n${body}`;
}

// ── tests ────────────────────────────────────────────────────────────────

describe('extractHilBlock', () => {
  it('extracts a simple <hysa-hil> block', () => {
    const out = modelOutput(VALID_HIL_JSON);
    const block = extractHilBlock(out);
    assert.ok(block !== null, 'block should not be null');
    const parsed = JSON.parse(block!);
    assert.equal(parsed.version, HIL_VERSION);
    assert.ok(parsed.intent);
  });

  it('handles tags with extra whitespace and capitals', () => {
    const out = `<Hysa-Hil>\n${VALID_HIL_JSON}\n</Hysa-Hil>`;
    assert.ok(extractHilBlock(out) !== null, 'should handle case-insensitive tags');
  });

  it('handles tags wrapped in a code fence', () => {
    const out = '```json\n<hysa-hil>\n' + VALID_HIL_JSON + '\n</hysa-hil>\n```';
    assert.ok(extractHilBlock(out) !== null, 'should handle fenced HIL');
  });

  it('returns null when <hysa-hil> tag is absent', () => {
    const out = 'Hello world\nThis is a plain response with no tags.';
    assert.equal(extractHilBlock(out), null);
  });

  it('returns null for completely empty input', () => {
    assert.equal(extractHilBlock(''), null);
  });
});

describe('validateHil (structural)', () => {
  it('returns empty array for a valid plan', () => {
    assert.deepEqual(validateHil(validPlan()), []);
  });

  it('catches missing root object', () => {
    const errs = validateHil('not an object at all');
    assert.ok(errs.some(e => /intent/i.test(e)), 'should flag missing intent');
  });

  it('catches missing intent.summary', () => {
    const plan = validPlan({ intent: { summary: '', goal: 'build' } });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /summary/i.test(e)), 'should flag empty summary');
  });

  it('catches invalid intent.goal', () => {
    const plan = validPlan({ intent: { summary: 'x', goal: 'invalid' as HilPlan['intent']['goal'] } });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /goal/i.test(e)), 'should flag invalid goal');
  });

  it('catches empty blueprint.components', () => {
    const plan = validPlan({ blueprint: { components: [] } });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /components/i.test(e)), 'should flag empty components');
  });

  it('catches component missing required asset', () => {
    const plan = validPlan({
      blueprint: { components: [{ id: 'a', asset: '', purpose: 'test' }] },
    });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /asset/i.test(e)), 'should flag empty asset');
  });

  it('catches empty safetyAndConstraints', () => {
    const plan = validPlan({ safetyAndConstraints: [] });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /safety/i.test(e)), 'should flag empty safety constraints');
  });

  it('catches missing executionPlan', () => {
    const plan = validPlan({ executionPlan: [] });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /executionPlan/i.test(e)), 'should flag empty execution plan');
  });

  it('catches step with non-positive number', () => {
    const plan = validPlan({
      executionPlan: [{ step: 0, action: 'do something', files: ['a.js'], success: 'runs' }],
    });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /step/i.test(e)), 'should flag step=0');
  });
});

describe('validateHil (forbidden patterns)', () => {
  it('catches "rm -rf" inside a constraint', () => {
    const plan = validPlan({
      safetyAndConstraints: [{ rule: 'rm -rf /tmp/*', reason: 'cleanup' }],
    });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /rm -rf/i.test(e)), 'should catch rm -rf');
  });

  it('catches "base64 data URI"', () => {
    const plan = validPlan({
      intent: { summary: 'build a page with base64 data URIs', goal: 'build' },
    });
    const errs = validateHil(plan);
    assert.ok(errs.some(e => /base64/i.test(e)), 'should catch base64 data URI');
  });

  it('allows a clean plan with no forbidden patterns', () => {
    assert.deepEqual(validateHil(validPlan()), []);
  });
});

describe('parseHil (integration)', () => {
  it('returns plan when output has a valid HIL block', () => {
    const out = modelOutput(VALID_HIL_JSON);
    const { plan, errors } = parseHil(out);
    assert.ok(plan !== null, 'plan should not be null');
    assert.deepEqual(errors, []);
    assert.equal(plan!.intent.goal, 'build');
  });

  it('returns errors when HIL block is missing', () => {
    const { plan, errors } = parseHil('Just some text, no HIL block at all');
    assert.equal(plan, null);
    assert.ok(errors.length > 0);
    assert.ok(errors.some(e => /Missing/i.test(e)), 'should report missing block');
  });

  it('returns errors when HIL block is empty', () => {
    const { plan, errors } = parseHil('<hysa-hil>\n</hysa-hil>');
    assert.equal(plan, null);
    assert.ok(errors.some(e => /empty/i.test(e)));
  });

  it('returns errors when HIL block is invalid JSON', () => {
    const { plan, errors } = parseHil('<hysa-hil>\n{bad json}\n</hysa-hil>');
    assert.equal(plan, null);
    assert.ok(errors.some(e => /JSON/i.test(e)), 'should report invalid JSON');
  });

  it('returns errors when structurally invalid', () => {
    const bad = JSON.stringify({ version: HIL_VERSION });
    const { plan, errors } = parseHil(modelOutput(bad));
    assert.equal(plan, null);
    assert.ok(errors.length > 0, 'should have structural errors');
  });

  it('detects forbidden pattern and returns errors', () => {
    const badPlan = JSON.stringify({
      ...validPlan(),
      safetyAndConstraints: [{ rule: 'use format c: to clean up', reason: 'cleanup' }],
    });
    const { plan, errors } = parseHil(modelOutput(badPlan));
    assert.equal(plan, null);
    assert.ok(errors.some(e => /format/i.test(e)));
  });
});

describe('hilReflectionPrompt', () => {
  it('contains [REFLECTION/FIX REQUIRED]', () => {
    const out = hilReflectionPrompt('previous output', ['issue1']);
    assert.ok(out.includes('[REFLECTION/FIX REQUIRED]'));
  });

  it('contains the reported error messages', () => {
    const out = hilReflectionPrompt('previous output', ['Missing intent', 'bad plan']);
    assert.ok(out.includes('Missing intent'));
    assert.ok(out.includes('bad plan'));
  });

  it('truncates long previous output to 24k chars', () => {
    const long = 'X'.repeat(30_000);
    const out = hilReflectionPrompt(long, ['error']);
    assert.ok(out.includes('…[truncated for context]'), 'should truncate');
    assert.ok(out.length < long.length + 2000, 'prompt should be shorter than 30k');
  });

  it('mentions the four required sections', () => {
    const out = hilReflectionPrompt('', ['issue']);
    assert.ok(out.includes('intent'));
    assert.ok(out.includes('blueprint'));
    assert.ok(out.includes('safetyAndConstraints'));
    assert.ok(out.includes('executionPlan'));
  });
});

describe('HIL marker & directive', () => {
  it('HIL_MARKER is <hysa-hil>', () => {
    assert.equal(HIL_MARKER, '<hysa-hil>');
  });

  it('HIL_SYSTEM_DIRECTIVE mentions all four sections', () => {
    assert.ok(HIL_SYSTEM_DIRECTIVE.includes('intent'));
    assert.ok(HIL_SYSTEM_DIRECTIVE.includes('blueprint'));
    assert.ok(HIL_SYSTEM_DIRECTIVE.includes('safetyAndConstraints'));
    assert.ok(HIL_SYSTEM_DIRECTIVE.includes('executionPlan'));
    assert.ok(HIL_SYSTEM_DIRECTIVE.includes(HIL_MARKER));
  });
});

describe('isHilPlan type guard', () => {
  it('returns true for a valid HilPlan', () => {
    assert.equal(isHilPlan(validPlan()), true);
  });

  it('returns false for null', () => {
    assert.equal(isHilPlan(null), false);
  });

  it('returns false for a plain object with missing intent', () => {
    assert.equal(isHilPlan({ version: '1.0' }), false);
  });
});

describe('self-correction integration (malformed HIL → reflection → fix)', () => {
  // Simulates a model that first emits NO HIL block, then (after feedback)
  // emits a valid HIL block + code. Proves the eval's validateRaw hook routes
  // malformed plans into the HIL reflection prompt.
  it('retries with the HIL reflection prompt when the HIL block is missing', async () => {
    const calls: string[] = [];
    const feedbacks: Array<string | undefined> = [];
    const rawOutputs = [
      // attempt 0: code but no HIL block (planning failure)
      'I built your app:\n=== FILE: index.html ===\n```html\n<!doctype html><main></main>\n```\n=== FILE: app.js ===\n```js\nconsole.log("ok");\n```\n',
      // attempt 1: valid HIL + code (passes)
      modelOutput(VALID_HIL_JSON, 'files'),
    ];
    const result = await runCorrectionLoop({
      fetch: async (feedback?: string) => {
        feedbacks.push(feedback);
        const raw = rawOutputs[calls.length] ?? rawOutputs[rawOutputs.length - 1];
        calls.push('fetch');
        return { raw, live: null };
      },
      extract: raw => {
        const out: Array<{ name: string; content: string }> = [];
        // naive extractor for the test: pull === FILE: blocks
        const re = /=== FILE: ([A-Za-z0-9_.-]+) ===\s*```[a-z]*\n([\s\S]*?)```/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(raw))) out.push({ name: m[1], content: m[2] });
        return out;
      },
      // Same hooks the eval uses.
      validateRaw: rawText => {
        const { errors } = parseHil(rawText);
        return { ok: errors.length === 0, issues: errors.map(e => `HIL: ${e}`) };
      },
      buildFeedback: (previousRaw, issues) =>
        issues.some(i => /HIL:|hysa-hil/i.test(i))
          ? hilReflectionPrompt(previousRaw, issues)
          : buildReflectionPrompt(previousRaw, issues),
      validate: () => ({ ok: true, issues: [] as string[] }),
      maxRetries: MAX_SELF_CORRECT_ATTEMPTS,
    });
    assert.equal(result.retriesCount, 1, 'exactly one correction cycle');
    assert.equal(feedbacks[0], undefined, 'first call has no feedback');
    assert.ok(feedbacks[1], 'second call receives feedback');
    assert.ok(
      feedbacks[1]!.includes('[REFLECTION/FIX REQUIRED]'),
      'feedback should be the reflection prompt',
    );
    assert.ok(
      feedbacks[1]!.includes('hysa-hil'),
      'feedback should be HIL-specific (routes to hilReflectionPrompt)',
    );
    assert.ok(
      feedbacks[1]!.includes('Missing HIL planning block'),
      'feedback should carry the validation error',
    );
    assert.deepEqual(result.issues, [], 'final attempt passes');
    assert.equal(result.files.length, 2, 'extracted both files');
  });

  it('exhausts the retry budget when the model never emits HIL', async () => {
    let calls = 0;
    const result = await runCorrectionLoop({
      fetch: async () => {
        calls++;
        return { raw: 'plain text, no HIL block, no files', live: null };
      },
      extract: () => [],
      validateRaw: rawText => {
        const { errors } = parseHil(rawText);
        return { ok: errors.length === 0, issues: errors.map(e => `HIL: ${e}`) };
      },
      validate: () => ({ ok: true, issues: [] as string[] }),
      maxRetries: MAX_SELF_CORRECT_ATTEMPTS,
    });
    assert.equal(calls, MAX_SELF_CORRECT_ATTEMPTS + 1, 'initial + all retries');
    assert.equal(result.retriesCount, MAX_SELF_CORRECT_ATTEMPTS);
    assert.ok(result.issues.some(i => /HIL/.test(i)), 'issues report the HIL failure');
  });
});

describe('round-trip: valid JSON → validate → plan', () => {
  it('a full pipeline from raw model output to validated plan', () => {
    const out = modelOutput(VALID_HIL_JSON);
    const { plan, errors } = parseHil(out);
    assert.deepEqual(errors, [], 'no errors expected');
    assert.ok(plan, 'plan should be non-null');
    assert.equal(plan!.blueprint.components.length, 2);
    assert.equal(plan!.executionPlan.length, 2);
    assert.ok(isHilPlan(plan), 'isHilPlan guard should pass');
    // Component ids should match
    const ids = plan!.blueprint.components.map(c => c.id);
    assert.deepEqual(ids, ['entry', 'engine']);
  });
});
