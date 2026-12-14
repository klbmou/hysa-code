import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KNOWLEDGE_HEADER,
  GOLDEN_CANVAS_HEADER,
  GOLDEN_UI_HEADER,
  clearKnowledgeCache,
  detectKnowledgeContext,
  getKnowledgeBundle,
  getUniversalKnowledgePrompt,
  hasKnowledgeBlock,
  loadCodeTemplates,
  loadKnowledgeDocs,
  type KnowledgeDoc,
} from '../src/knowledge/knowledge-manager.js';

const CANVAS_MARKER = /black-screen|ZERO black-screen/i;
const WEB_MARKER = /backdrop-filter|--hy-bg|dark mode/i;
const CLEAN_MARKER = /unhandled exception|separation of concerns/i;
const CANVAS_ENGINE_MARKER = /requestAnimFrame|boxCollides|isDown|resources\.load/i;
const UI_RESET_MARKER = /box-sizing: border-box|visually-hidden/i;
const DARK_TOKENS_MARKER = /--gray-12|--shadow-5|--ease-bounce-1/;

test('knowledge directory loads all three rulebooks deterministically', () => {
  const docs = loadKnowledgeDocs();
  const filenames = docs.map(d => d.filename);
  assert.ok(docs.length >= 4, `expected >=4 docs, got ${docs.length}: ${filenames.join(', ')}`);
  assert.ok(filenames.includes('canvas-game-rules.md'));
  assert.ok(filenames.includes('web-app-rules.md'));
  assert.ok(filenames.includes('clean-code-architecture.md'));
  assert.ok(filenames.includes('planning-architecture.md'));
  const sorted = [...filenames].sort();
  assert.deepEqual(filenames, sorted, 'docs must be sorted by filename');
  for (const d of docs) {
    assert.ok(d.content.trim().length > 200, `${d.filename} should be a substantive rulebook`);
    assert.ok(d.title.length > 0);
  }
});

test('game/canvas requests receive canvas-game-rules', () => {
  const prompt = getUniversalKnowledgePrompt("build a Space Invaders game on an HTML5 canvas");
  assert.ok(prompt.includes(KNOWLEDGE_HEADER), 'must carry the constitution header');
  assert.ok(CANVAS_MARKER.test(prompt), 'canvas rulebook content must be present');
  assert.ok(CLEAN_MARKER.test(prompt), 'clean-code rulebook is always present');
});

test('web/app/ui requests receive web-app-rules', () => {
  const prompt = getUniversalKnowledgePrompt('Create a modern landing page app with a dashboard UI');
  assert.ok(prompt.includes(KNOWLEDGE_HEADER));
  assert.ok(WEB_MARKER.test(prompt), 'web-app rulebook content must be present');
  assert.ok(CLEAN_MARKER.test(prompt), 'clean-code rulebook is always present');
});

test('game intent injects the golden canvas starter code under its header', () => {
  const prompt = getUniversalKnowledgePrompt('build me a space shooter game on canvas');
  assert.ok(prompt.includes(GOLDEN_CANVAS_HEADER), 'golden canvas header must be present');
  assert.ok(CANVAS_ENGINE_MARKER.test(prompt), 'canvas engine boilerplate must be injected');
  assert.ok(!prompt.includes(GOLDEN_UI_HEADER), 'web UI reset must NOT leak into a pure game');
});

test('web intent injects the golden UI reset + dark tokens under its header', () => {
  const prompt = getUniversalKnowledgePrompt('Create a modern dashboard web app interface');
  assert.ok(prompt.includes(GOLDEN_UI_HEADER), 'golden UI header must be present');
  assert.ok(UI_RESET_MARKER.test(prompt), 'base-reset.css must be injected');
  assert.ok(DARK_TOKENS_MARKER.test(prompt), 'modern-dark-tokens.css must be injected');
  assert.ok(!prompt.includes(GOLDEN_CANVAS_HEADER), 'canvas engine must NOT leak into a web app');
});

test('neutral request carries rulebooks but no golden boilerplate', () => {
  const prompt = getUniversalKnowledgePrompt('Please summarize the key points of this document');
  assert.ok(!prompt.includes(GOLDEN_CANVAS_HEADER), 'no canvas boilerplate for neutral request');
  assert.ok(!prompt.includes(GOLDEN_UI_HEADER), 'no UI boilerplate for neutral request');
});

test('Arabic game request also injects the golden canvas engine', () => {
  const prompt = getUniversalKnowledgePrompt('ابنِ لعبة أركيد بسيطة');
  assert.ok(prompt.includes(GOLDEN_CANVAS_HEADER), 'golden canvas starter must follow Arabic game intent');
  assert.ok(CANVAS_ENGINE_MARKER.test(prompt));
});

test('loadCodeTemplates returns the four golden boilerplates deterministically', () => {
  const templates = loadCodeTemplates();
  const filenames = templates.map(t => t.filename);
  assert.equal(filenames.includes('canvas-engine-base.js'), true);
  assert.equal(filenames.includes('base-index.html'), true);
  assert.equal(filenames.includes('base-reset.css'), true);
  assert.equal(filenames.includes('modern-dark-tokens.css'), true);
  const sorted = [...filenames].sort();
  assert.deepEqual(filenames, sorted, 'templates must be sorted by filename');
  for (const t of templates) {
    assert.ok(t.content.trim().length > 50, `${t.filename} must be substantive`);
  }
});

test('getKnowledgeBundle exposes selected golden templates', () => {
  const bundle = getKnowledgeBundle('build a game');
  const names = bundle.templates.map(t => t.filename);
  assert.ok(names.includes('canvas-engine-base.js'), 'game template selected');
  assert.ok(bundle.prompt.includes(GOLDEN_CANVAS_HEADER), 'prompt carries the canvas panel');
  assert.ok(!names.includes('base-index.html'), 'base-index.html is reference-only, never selected');
});

test('casual Chat does not leak golden templates', () => {
  const bundle = getKnowledgeBundle('مرحبا');
  assert.equal(bundle.prompt, '');
  assert.deepEqual(bundle.templates, [], 'no templates for casual chat');
});

test('clean-code-architecture is ALWAYS appended (neutral request)', () => {
  const prompt = getUniversalKnowledgePrompt('Please summarize the key points of this document');
  assert.ok(prompt.includes(KNOWLEDGE_HEADER));
  assert.ok(CLEAN_MARKER.test(prompt), 'clean-code must be present for every request');
  assert.ok(!CANVAS_MARKER.test(prompt), 'canvas rules must NOT leak into neutral requests');
  assert.ok(!WEB_MARKER.test(prompt), 'web rules must NOT leak into neutral requests');
});

test('game + web signals in one request select BOTH rulebooks', () => {
  const prompt = getUniversalKnowledgePrompt('a game dashboard web app with a canvas minimap');
  assert.ok(CANVAS_MARKER.test(prompt));
  assert.ok(WEB_MARKER.test(prompt));
  assert.ok(CLEAN_MARKER.test(prompt));
});

test('Arabic game request correctly triggers canvas rules', () => {
  const { game } = detectKnowledgeContext('ساعدني في بناء لعبة بسيطة');
  assert.equal(game, true);
  const prompt = getUniversalKnowledgePrompt('ابنِ لعبة أركيد');
  assert.ok(CANVAS_MARKER.test(prompt));
});

test('Arabic web/e-commerce request triggers web UI boilerplates', () => {
  const { web } = detectKnowledgeContext('أنشئ موقع متجر إلكتروني متكامل');
  assert.equal(web, true);
  const prompt = getUniversalKnowledgePrompt("أنشئ موقع متجر إلكتروني للتقنيات الحديثة باسم 'HYSA Tech Store'");
  assert.ok(prompt.includes(GOLDEN_UI_HEADER), 'golden UI header must be injected');
  assert.ok(UI_RESET_MARKER.test(prompt), 'base-reset.css must be injected');
  assert.ok(DARK_TOKENS_MARKER.test(prompt), 'modern-dark-tokens.css must be injected');
});

test('hasKnowledgeBlock detects the constitution marker (idempotency guard)', () => {
  const prompt = getUniversalKnowledgePrompt('make a game');
  assert.equal(hasKnowledgeBlock(prompt), true);
  assert.equal(hasKnowledgeBlock('plain system prompt'), false);
  assert.equal(hasKnowledgeBlock(KNOWLEDGE_HEADER), true);
});

test('missing/empty knowledge directory degrades to empty prompt', () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'hysa-know-'));
  try {
    const prompt = getUniversalKnowledgePrompt('build a game', { knowledgeDir: emptyDir });
    assert.equal(prompt, '');
    const bundle = getKnowledgeBundle('build a game', { knowledgeDir: emptyDir });
    assert.equal(bundle.loaded, false);
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('override knowledge dir is honored and re-reads files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hysa-know-'));
  try {
    writeFileSync(join(dir, 'canvas-game-rules.md'), '# Canvas Override\n\nrequestAnimationFrame mandate');
    const prompt = getUniversalKnowledgePrompt('make a game', { knowledgeDir: dir });
    assert.ok(prompt.includes(KNOWLEDGE_HEADER));
    assert.ok(/Canvas Override/.test(prompt));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('getKnowledgeBundle exposes structured selection metadata', () => {
  const bundle = getKnowledgeBundle('build a game app');
  assert.equal(bundle.loaded, true);
  assert.ok(bundle.prompt.includes(KNOWLEDGE_HEADER));
  const matched = bundle.docs.filter((d: KnowledgeDoc) => d.matched).map(d => d.kind);
  assert.ok(matched.includes('game'), 'game doc must be matched');
  assert.ok(matched.includes('web'), 'web doc must be matched for "app"');
  assert.ok(matched.includes('clean'), 'clean doc must always be matched');
  assert.ok(bundle.docs.every((d: KnowledgeDoc) => d.content.length > 0), 'docs carry full content');
});

test('knowledge cache can be cleared and rebuilt deterministically', () => {
  const first = getUniversalKnowledgePrompt('build a game'.repeat(1));
  clearKnowledgeCache();
  const second = getUniversalKnowledgePrompt('build a game'.repeat(1));
  assert.equal(first, second);
});

test('blank user text returns empty (treated as casual idle — no constitutions)', () => {
  const prompt = getUniversalKnowledgePrompt('');
  assert.equal(prompt, '', 'blank text must not trigger knowledge constitutions');
});