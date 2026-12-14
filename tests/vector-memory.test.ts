import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FEW_SHOT_HEADER,
  addEntry,
  configureVectorMemory,
  fewShotPrompt,
  indexIqOutputs,
  indexSuccessfulOutputs,
  indexTemplates,
  loadMemory,
  resetVectorMemory,
  saveMemory,
  searchMemory,
  type MemoryEntry,
} from '../src/knowledge/vector-memory.js';

let sandbox: string;
let storageFile: string;
let iqRoot: string;
let templatesRoot: string;

function write(path: string, content: string): void {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (idx > 0) mkdirSync(path.slice(0, idx), { recursive: true });
  writeFileSync(path, content);
}

before(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'hysa-vmem-'));
  storageFile = join(sandbox, 'store.json');
  iqRoot = join(sandbox, 'iq-tests');
  templatesRoot = join(sandbox, 'templates');
  configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
});

after(() => {
  try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* best-effort */ }
});

function seedFixtures(): void {
  write(join(iqRoot, 'flash', 'test1-quadtree', 'index.html'),
    '<!DOCTYPE html><html lang="ar"><body><canvas id="game-canvas"></canvas>' +
    '<div class="panel" id="stats"></div><script src="app.js"></script>' +
    '<script>window.addEventListener("error", () => {});</script></body></html>');
  write(join(iqRoot, 'flash', 'test1-quadtree', 'app.js'),
    'const Quadtree = {}; function insertionSort() {}; function physicsStep() {' +
    '  // particle physics, gravity, elastic collision, quadtree O(N log N)' +
    '  return requestAnimationFrame(physicsStep); } physicsStep();');
  write(join(iqRoot, 'flash', 'test1-quadtree', 'style.css'),
    'body { background:#0b0e14; color:#e8ecf4; } .panel { backdrop-filter: blur(8px); }');

  write(join(iqRoot, 'pro', 'test2-crdt', 'sync-engine.js'),
    '// LWW-Element-Set CRDT: addSet, removeSet, stateVector, offline-first sync' +
    'export const SyncEngine = { merge: () => {} };');
  write(join(iqRoot, 'pro', 'test2-crdt', 'index.html'),
    '<!DOCTYPE html><html lang="ar"><body><pre id="out"></pre><script src="sync-engine.js"></script></body></html>');

  write(join(templatesRoot, 'base-index.html'),
    '<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"></head><body>template</body></html>');
  write(join(templatesRoot, 'canvas-engine-base.js'), '// golden canvas engine boilerplate\nfunction bootEngine(){}');
}

describe('vector-memory: storage', () => {
  it('addEntry persists an entry that loadMemory re-reads after cache reset', () => {
    configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
    const entry: MemoryEntry = {
      id: 'hysa-benchmarks/iq-tests/pro/test3-memory/index.html',
      title: '3 memory',
      tags: ['memory', 'leak', 'verified'],
      source: 'hysa-benchmarks/iq-tests/pro/test3-memory/index.html',
      kind: 'app',
      text: 'const MemoryLeakDiagnosticTool = { heal: () => {} };',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    addEntry(entry);
    resetVectorMemory();
    const loaded = loadMemory();
    assert.ok(loaded.some(e => e.id === entry.id && e.kind === 'app'));
    assert.equal(existsSync(storageFile), true);
  });

  it('saveMemory round-trips through the JSON file', () => {
    const store = loadMemory();
    assert.ok(store.length >= 1);
    const copy = JSON.stringify(store);
    saveMemory(store);
    resetVectorMemory();
    assert.equal(JSON.stringify(loadMemory()), copy);
  });
});

describe('vector-memory: indexing', () => {
  before(() => {
    seedFixtures();
  });

  it('indexIqOutputs captures bundled apps with intent tags', () => {
    configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
    resetVectorMemory();
    const entries = indexIqOutputs();
    const quadtree = entries.find(e => /quadtree/.test(e.title));
    const crdt = entries.find(e => /crdt/.test(e.title));
    assert.ok(quadtree, 'quadtree app indexed');
    assert.ok(crdt, 'crdt app indexed');
    assert.ok(quadtree!.tags.includes('physics') && quadtree!.tags.includes('canvas'));
    assert.ok(quadtree!.text.includes('===x===') || quadtree!.text.includes('index.html'));

    assert.ok(crdt!.tags.includes('crdt') && crdt!.tags.includes('sync'));
    assert.equal(quadtree!.kind, 'app');
  });

  it('indexTemplates captures golden boilerplates as templates', () => {
    configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
    resetVectorMemory();
    const templates = indexTemplates();
    const base = templates.find(e => e.id.endsWith('base-index.html'));
    const canvas = templates.find(e => e.id.endsWith('canvas-engine-base.js'));
    assert.ok(base && base.kind === 'template');
    assert.ok(canvas && canvas.tags.includes('canvas'));
  });

  it('indexSuccessfulOutputs merges templates + IQ apps into the store', () => {
    configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
    resetVectorMemory();
    const size = indexSuccessfulOutputs();
    assert.ok(size >= 4, `expected >=4 entries, got ${size}`);
    const store = loadMemory();
    assert.ok(store.some(e => e.kind === 'template'));
    assert.ok(store.some(e => e.kind === 'app'));
  });
});

describe('vector-memory: retrieval', () => {
  before(() => {
    seedFixtures();
    configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
    resetVectorMemory();
    indexSuccessfulOutputs();
  });

  it('returns the physics/quadtree success for a physics-canvas intent', () => {
    const matches = searchMemory('physics canvas particle collisions quadtree', { topK: 3 });
    assert.ok(matches.length > 0);
    const top = matches[0].entry.title;
    assert.match(top, /quadtree/i);
    assert.ok(matches[0].score > 0);
  });

  it('returns the CRDT success for an offline-sync intent', () => {
    const matches = searchMemory('نظام مزامنة Offline-First CRDT بدون أنترنت', { topK: 2 });
    assert.ok(matches.length > 0);
    assert.match(matches[0].entry.title, /crdt/i);
  });

  it('is deterministic — same query, same order', () => {
    const a = searchMemory('canvas physics engine').map(m => m.entry.id);
    const b = searchMemory('canvas physics engine').map(m => m.entry.id);
    assert.deepEqual(a, b);
  });

  it('returns nothing for an empty query', () => {
    assert.deepEqual(searchMemory('   '), []);
  });
});

describe('vector-memory: few-shot injection', () => {
  before(() => {
    seedFixtures();
    configureVectorMemory({ storageFile, iqTestsRoot: iqRoot, templatesRoot });
    resetVectorMemory();
    indexSuccessfulOutputs();
  });

  it('injects the banner and a relevant snippet for a matching intent', () => {
    const prompt = fewShotPrompt('build a quadtree physics canvas', { topK: 2 });
    assert.match(prompt, new RegExp(FEW_SHOT_HEADER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(prompt, /quadtree|physics|particle/i);
  });

  it('returns an empty string when nothing matches', () => {
    assert.equal(fewShotPrompt('ampere quantum teleportation zeta'), '');
  });

  it('stays bounded to the maxChars budget', () => {
    const prompt = fewShotPrompt('canvas physics', { topK: 3, maxChars: 900 });
    assert.ok(prompt.length < 1200, `bounded, got ${prompt.length}`);
  });
});