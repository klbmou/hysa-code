import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KNOWLEDGE_HEADER,
  getKnowledgeBundle,
  getUniversalKnowledgePrompt,
  isCasualConversation,
} from '../src/knowledge/knowledge-manager.js';

const ARCH_PLAN_MARKER = /<architecture_plan>|Layout & UI Structure|Game Loop & State Mechanics|Visuals & Audio Synthesis|\bthinking\b/i;

test('casual prompts bypass knowledge constitutions (English)', () => {
  for (const p of ['hi', 'hello', 'hey there', 'Hello, how are you?', 'sup', 'good morning']) {
    assert.equal(isCasualConversation(p), true, `expected casual: "${p}"`);
    assert.equal(getUniversalKnowledgePrompt(p), '', `no constitutions for casual: "${p}"`);
  }
});

test('casual prompts bypass knowledge constitutions (Arabic greetings)', () => {
  for (const p of ['السلام عليكم', 'مرحبا', 'سلام', 'اهلا', 'كيفك', 'كيف حالك', 'عليكم السلام']) {
    assert.equal(isCasualConversation(p), true, `expected casual: "${p}"`);
    assert.equal(getUniversalKnowledgePrompt(p), '', `no constitutions for casual: "${p}"`);
  }
});

test('getKnowledgeBundle reports empty docs/prompt for casual chat', () => {
  const bundle = getKnowledgeBundle('السلام عليكم');
  assert.equal(bundle.prompt, '');
  assert.deepEqual(bundle.docs, [], 'no knowledge docs should be selected for casual chat');
});

test('code/game/app requests are NOT casual and keep the constitution', () => {
  for (const p of [
    'Build a canvas game',
    'انشئ لعبة',
    'Create a login page app',
    'write a python script',
    'help me fix this bug in the code',
  ]) {
    assert.equal(isCasualConversation(p), false, `expected NON-casual: "${p}"`);
    assert.ok(getUniversalKnowledgePrompt(p).includes(KNOWLEDGE_HEADER), `constitution present: "${p}"`);
  }
});

test('game generation prompt injects the mandatory planning architecture', () => {
  const prompt = getUniversalKnowledgePrompt('make a canvas space shooter game with enemies and audio');
  assert.ok(prompt.includes(KNOWLEDGE_HEADER));
  assert.ok(ARCH_PLAN_MARKER.test(prompt), 'planning-architecture rulebook must be injected');
  assert.ok(/<thinking>|before writing any code|architecture_plan/i.test(prompt));
});

test('planning + clean + canvas rulebooks all present for a game request', () => {
  const bundle = getKnowledgeBundle('build a game');
  const kinds = bundle.docs.map(d => d.kind);
  assert.ok(kinds.includes('game'), 'canvas rules');
  assert.ok(kinds.includes('clean'), 'clean-code rules');
  assert.ok(kinds.includes('planning'), 'planning architecture always present');
  assert.ok(!kinds.includes('web'), 'web rules not selected for a pure game');
});

test('casual takes precedence even when greeting mixes a task word', () => {
  // "hello" alone is casual; once real task language appears it is NOT casual.
  assert.equal(isCasualConversation('hello'), true);
  assert.equal(isCasualConversation('hello, build me a game'), false);
  assert.equal(isCasualConversation('السلام عليكم، اكتب لي لعبة'), false);
});

test('intent guard is deterministic and stable across calls', () => {
  const a = isCasualConversation('كيفك');
  const b = isCasualConversation('كيفك');
  assert.equal(a, true);
  assert.equal(a, b);
});