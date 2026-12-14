import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getUniversalKnowledgePrompt,
  isCasualConversation,
  KNOWLEDGE_HEADER,
} from '../src/knowledge/knowledge-manager.js';
import { getCasualGreetingReply } from '../src/web/controllers/chat.controller.js';

const TECHNICAL_ARTIFACTS = /\[UNIVERSAL ARCHITECTURAL CONSTITUTION|architecture_plan|<thinking>|=== FILE:|Game Loop & State Mechanics|requestAnimationFrame|--hy-/i;

test('Arabic casual greeting returns a friendly Arabic reply', () => {
  const reply = getCasualGreetingReply('السلام عليكم');
  assert.match(reply, /[\u0600-\u06FF]/, 'reply must be in Arabic');
  assert.match(reply, /أهلاً|أهلا|وسهلا/, 'reply must be a greeting');
  assert.ok(!TECHNICAL_ARTIFACTS.test(reply), 'no technical system-prompt artifacts in casual reply');
});

test('English casual greeting returns a friendly English reply', () => {
  const reply = getCasualGreetingReply('hello');
  assert.match(reply, /Hey there|hello|Hey/i, 'reply must be a greeting');
  assert.ok(!TECHNICAL_ARTIFACTS.test(reply), 'no technical system-prompt artifacts in casual reply');
});

test('casual greetings inject ZERO knowledge constitutions (no artifacts sent to model)', () => {
  for (const p of ['السلام عليكم', 'مرحبا', 'hi', 'hello', 'كيفك', 'good morning']) {
    assert.equal(isCasualConversation(p), true, `casual: "${p}"`);
    assert.equal(getUniversalKnowledgePrompt(p), '', `no knowledge block for "${p}"`);
  }
});

test('game generation requests ARE intended for code and carry the mandatory planning block', () => {
  const gamePrompt = 'أنشئ لعبة Cyberpunk Space Defender بأسلوب Synthwave مع نظام أعداء ومؤثرات صوتية';
  assert.equal(isCasualConversation(gamePrompt), false, 'a game request is NOT casual');
  const knowledge = getUniversalKnowledgePrompt(gamePrompt);
  assert.ok(knowledge.includes(KNOWLEDGE_HEADER), 'constitution block attached');
  assert.match(knowledge, /<thinking>/, 'must mandate a <thinking> block before code');
  assert.match(knowledge, /<architecture_plan>/, 'must mandate an <architecture_plan> block');
  assert.match(knowledge, /Layout & UI Structure/);
  assert.match(knowledge, /Game Loop & State Mechanics/);
  assert.match(knowledge, /Visuals & Audio Synthesis/);
  assert.match(knowledge, /BEFORE writing any executable code/, 'thinking must precede any code');
  assert.match(knowledge, /reads? its own|copies?.*plan|confirm/, 'generator must read back its own plan');
});

test('English code-generation requests carry planning + clean + matching rulebook', () => {
  const knowledge = getUniversalKnowledgePrompt('Write an HTML5 canvas game with enemies and audio');
  assert.match(knowledge, /<architecture_plan>/);
  assert.match(knowledge, /black-screen/, 'canvas-game-rules split in');
  assert.match(knowledge, /unhandled exception/, 'clean-code split in');
});