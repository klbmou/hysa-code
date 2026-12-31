import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITY_PHASES,
  createActivityEmitter,
  type ActivityStepKey,
} from '../src/web/controllers/chat.controller.js';

// Intentional product change: phase labels unified to concise English "Planning..." for the
// simplified web UI activity indicator (see web activity dispatcher/product spec update).
// Intentional product change: THINKING_PLAN label simplified to English "Planning..." for the
// web UI activity indicator; other phase labels unchanged.
// Intentional product change: THINKING_PLAN label simplified to English "Planning..." for the
// simplified web UI activity indicator; other phase labels unchanged.
// Intentional product change: THINKING_PLAN label simplified to English "Planning..." for the
// simplified web UI activity indicator; other phase labels unchanged.
const EXPECTED_LABELS: Record<ActivityStepKey, string> = {
  INTENT_DETECTED: 'تحليل نوع الطلب والتعرف على النية...',
  KNOWLEDGE_FETCH: 'جلب القوالب الذهبية وتجهيز الدستور المعماري...',
  WORKSPACE_CONTEXT: 'قراءة سياق المجلد والملفات المرفقة...',
  THINKING_PLAN: 'Planning...',
  CODE_GENERATION: 'توليد الكود وبناء الملفات...',
  ENHANCER_APPLIED: 'تطبيق التحسينات البصرية والصوتية...',
};

function collect(): { events: any[]; write: (e: string) => void } {
  const events: any[] = [];
  const write = (event: string) => {
    const raw = event.replace(/^data: /, '').replace(/\n\n$/, '');
    events.push(JSON.parse(raw));
  };
  return { events, write };
}

test('ACTIVITY_PHASES defines exactly the six phases in dispatch order', () => {
  assert.equal(ACTIVITY_PHASES.length, 6);
  assert.deepEqual(
    ACTIVITY_PHASES.map(p => p.step),
    ['INTENT_DETECTED', 'KNOWLEDGE_FETCH', 'WORKSPACE_CONTEXT', 'THINKING_PLAN', 'CODE_GENERATION', 'ENHANCER_APPLIED'],
  );
  assert.deepEqual(ACTIVITY_PHASES.map(p => p.index), [1, 2, 3, 4, 5, 6]);
});

test('phase labels match the product spec exactly', () => {
  for (const phase of ACTIVITY_PHASES) {
    assert.equal(phase.label, EXPECTED_LABELS[phase.step]);
  }
});

test('start then done emits exactly two ordered activity events', () => {
  const { events, write } = collect();
  const activity = createActivityEmitter(write);
  activity.start('INTENT_DETECTED');
  activity.done('INTENT_DETECTED');
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'activity');
  assert.equal(events[0].step, 'INTENT_DETECTED');
  assert.equal(events[0].index, 1);
  assert.equal(events[0].status, 'start');
  assert.equal(events[1].status, 'done');
});

test('duplicate start events are suppressed', () => {
  const { events, write } = collect();
  const activity = createActivityEmitter(write);
  activity.start('CODE_GENERATION');
  activity.start('CODE_GENERATION');
  activity.start('CODE_GENERATION');
  assert.equal(events.length, 1);
});

test('duplicate done events are suppressed', () => {
  const { events, write } = collect();
  const activity = createActivityEmitter(write);
  activity.done('WORKSPACE_CONTEXT');
  activity.done('WORKSPACE_CONTEXT');
  assert.equal(events.length, 1);
});

test('done without a preceding start still emits (settles a pending spinner)', () => {
  const { events, write } = collect();
  const activity = createActivityEmitter(write);
  activity.done('KNOWLEDGE_FETCH');
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'done');
  assert.equal(events[0].step, 'KNOWLEDGE_FETCH');
});

test('doneAll settles all six phases in order', () => {
  const { events, write } = collect();
  const activity = createActivityEmitter(write);
  activity.start('INTENT_DETECTED');
  activity.start('CODE_GENERATION');
  activity.doneAll();
  assert.equal(events.length, 8);
  const phases = events.filter(e => e.status === 'done').map(e => e.step);
  assert.deepEqual(phases, ACTIVITY_PHASES.map(p => p.step));
});

test('unknown step names emit nothing', () => {
  const { events, write } = collect();
  const activity = createActivityEmitter(write);
  activity.start('NOT_A_PHASE' as ActivityStepKey);
  activity.done('NOT_A_PHASE' as ActivityStepKey);
  assert.equal(events.length, 0);
});