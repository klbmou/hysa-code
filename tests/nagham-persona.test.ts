import test from 'node:test';
import assert from 'node:assert/strict';
import { NAGHAM_APP_ID, buildNaghamSystemPrompt, isNaghamClient } from '../src/prompts/nagham.js';

test('isNaghamClient recognizes only the Nagham app id', () => {
  assert.equal(NAGHAM_APP_ID, 'nagham');
  assert.equal(isNaghamClient('nagham'), true);
  assert.equal(isNaghamClient(' NAGHAM '), true);
  assert.equal(isNaghamClient('web'), false);
  assert.equal(isNaghamClient(undefined), false);
  assert.equal(isNaghamClient(42), false);
});

test('Nagham prompt establishes its own identity', () => {
  const prompt = buildNaghamSystemPrompt();
  assert.ok(prompt.includes('نغم'));
  assert.ok(prompt.includes('رفيقة ذكية مستقلة تعيش على جهاز المستخدم'));
  // Isolation contract: the persona never carries the tool-call protocol.
  assert.equal(prompt.includes('<tool_call>'), false);
});

test('Nagham prompt never leaks the generic HYSA persona', () => {
  const prompt = buildNaghamSystemPrompt();
  assert.equal(prompt.includes('HYSA'), false);
  assert.equal(prompt.includes('SOVEREIGN'), false);
  assert.equal(prompt.includes('UNIVERSAL_SOVEREIGN_PERSONA'), false);
  assert.equal(prompt.toLowerCase().includes('coding companion'), false);
  assert.equal(prompt.includes('Project Context Map'), false);
});

test('Nagham prompt adds user and workspace context only when provided', () => {
  const bare = buildNaghamSystemPrompt();
  assert.equal(bare.includes('Yahia'), false);
  assert.equal(bare.includes('src/app.ts'), false);

  const contextual = buildNaghamSystemPrompt({
    userName: 'Yahia',
    workspace: { type: 'expo', fileCount: 12, tree: 'src/app.ts' },
  });
  assert.ok(contextual.includes('Yahia'));
  assert.ok(contextual.includes('expo'));
  assert.ok(contextual.includes('12'));
  assert.ok(contextual.includes('src/app.ts'));
});

test('Nagham prompt is deterministic', () => {
  const a = buildNaghamSystemPrompt({ userName: 'Yahia' });
  const b = buildNaghamSystemPrompt({ userName: 'Yahia' });
  assert.equal(a, b);
});
