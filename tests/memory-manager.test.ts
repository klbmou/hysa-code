import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MEMORY_BLOCK_TITLE,
  applyWorkspaceMemoryUpdate,
  buildWorkspaceMemoryBlock,
  createEmptyMemory,
  ensureMemoryFile,
  getMemoryFilePath,
  hasMemoryContent,
  hasWorkspaceMemory,
  injectWorkspaceMemory,
  readWorkspaceMemory,
  saveWorkspaceMemory,
} from '../src/memory/memory-manager.js';
import { updateWorkspaceMemoryTool } from '../src/tools/update_memory.js';

const tempRoots: string[] = [];

function makeTempRoot(tag: string): string {
  const root = mkdtempSync(join(tmpdir(), `hysa-memory-test-${tag}-`));
  tempRoots.push(root);
  return root;
}

function cleanupTempRoots(): void {
  for (const root of tempRoots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
  tempRoots.length = 0;
}

test('init: ensureMemoryFile creates .hysa/memory.json with empty schema', () => {
  const root = makeTempRoot('init');
  const { path, created } = ensureMemoryFile(root);
  assert.equal(created, true);
  assert.equal(path, getMemoryFilePath(root));
  assert.equal(path.endsWith(`${join('.hysa', 'memory.json')}`), true);
  assert.equal(existsSync(path), true);
  const parsed = JSON.parse(readFileSync(path, 'utf-8'));
  assert.deepEqual(Object.keys(parsed).sort(), [
    'architecturalDecisions',
    'customPreferences',
    'projectName',
    'resolvedIssues',
    'techStack',
  ]);
  assert.equal(parsed.projectName, '');
  assert.deepEqual(parsed.techStack, []);
  assert.deepEqual(parsed.architecturalDecisions, []);
  assert.deepEqual(parsed.resolvedIssues, []);
  assert.deepEqual(parsed.customPreferences, []);
  const second = ensureMemoryFile(root);
  assert.equal(second.created, false);
});

test('init: getMemoryFilePath is unchanged when memory.json already exists', () => {
  const root = makeTempRoot('exists');
  mkdirSync(join(root, '.hysa'), { recursive: true });
  writeFileSync(join(root, '.hysa', 'memory.json'), JSON.stringify(createEmptyMemory()));
  const { created } = ensureMemoryFile(root);
  assert.equal(created, false);
  const raw = JSON.parse(readFileSync(join(root, '.hysa', 'memory.json'), 'utf-8'));
  assert.equal(raw.projectName, '');
});

test('read: missing file returns empty memory without throwing', () => {
  const root = makeTempRoot('missing');
  const memory = readWorkspaceMemory(root);
  assert.deepEqual(memory, createEmptyMemory());
  assert.equal(hasWorkspaceMemory(root), false);
});

test('read: corrupt JSON returns empty memory without throwing', () => {
  const root = makeTempRoot('corrupt');
  mkdirSync(join(root, '.hysa'), { recursive: true });
  writeFileSync(join(root, '.hysa', 'memory.json'), '{not valid json!!');
  assert.deepEqual(readWorkspaceMemory(root), createEmptyMemory());
});

test('update: appends tech stack and architectural rules, de-duplicates, persists', () => {
  const root = makeTempRoot('append');
  applyWorkspaceMemoryUpdate({ type: 'tech_stack', content: 'TypeScript' }, root);
  applyWorkspaceMemoryUpdate({ type: 'tech_stack', content: 'Node.js' }, root);
  applyWorkspaceMemoryUpdate({ type: 'tech_stack', content: 'TypeScript' }, root);
  applyWorkspaceMemoryUpdate({ type: 'architectural_rule', content: 'All cross-module calls go through registry.ts' }, root);
  applyWorkspaceMemoryUpdate({ type: 'architectural_rule', content: 'All cross-module calls go through registry.ts' }, root);

  const memory = readWorkspaceMemory(root);
  assert.deepEqual(memory.techStack, ['TypeScript', 'Node.js']);
  assert.deepEqual(memory.architecturalDecisions, ['All cross-module calls go through registry.ts']);
  assert.equal(hasMemoryContent(memory), true);
  assert.equal(hasWorkspaceMemory(root), true);
});

test('update: resolved_bug stores issue, solution, and date', () => {
  const root = makeTempRoot('bug');
  applyWorkspaceMemoryUpdate(
    { type: 'resolved_bug', issue: 'SSE stage events dropped', solution: 'Emit type=stage after every token flush', date: '2026-09-01' },
    root,
  );
  const memory = readWorkspaceMemory(root);
  assert.equal(memory.resolvedIssues.length, 1);
  assert.equal(memory.resolvedIssues[0].issue, 'SSE stage events dropped');
  assert.equal(memory.resolvedIssues[0].solution, 'Emit type=stage after every token flush');
  assert.equal(memory.resolvedIssues[0].date, '2026-09-01');
});

test('update: project_name and preference updates mutate the right fields', () => {
  const root = makeTempRoot('misc');
  applyWorkspaceMemoryUpdate({ type: 'project_name', content: 'HYSA' }, root);
  applyWorkspaceMemoryUpdate({ type: 'preference', content: 'Use tabs for indentation' }, root);
  const memory = readWorkspaceMemory(root);
  assert.equal(memory.projectName, 'HYSA');
  assert.deepEqual(memory.customPreferences, ['Use tabs for indentation']);
});

test('injection: block contains Project Stack / Architectural Rules / Known Past Fixes', () => {
  const root = makeTempRoot('block');
  applyWorkspaceMemoryUpdate({ type: 'tech_stack', content: 'TypeScript' }, root);
  applyWorkspaceMemoryUpdate({ type: 'architectural_rule', content: 'Registry pattern for tools' }, root);
  applyWorkspaceMemoryUpdate({ type: 'resolved_bug', issue: 'Crash on empty input', solution: 'Add guard clause', date: '2026-09-05' }, root);

  const block = buildWorkspaceMemoryBlock(readWorkspaceMemory(root));
  assert.ok(block.startsWith(MEMORY_BLOCK_TITLE));
  assert.ok(block.includes('Project Stack: TypeScript'));
  assert.ok(block.includes('Architectural Rules: Registry pattern for tools'));
  assert.ok(block.includes('Known Past Fixes: Crash on empty input: Add guard clause (2026-09-05)'));
});

test('injection: empty memory produces no block and leaves prompt untouched', () => {
  const root = makeTempRoot('empty-prompt');
  const prompt = 'You are the HYSA assistant.';
  assert.equal(buildWorkspaceMemoryBlock(createEmptyMemory()), '');
  assert.equal(injectWorkspaceMemory(prompt, root), prompt);
});

test('injection: appends high-priority block to the prompt when memory exists', () => {
  const root = makeTempRoot('prompt');
  applyWorkspaceMemoryUpdate({ type: 'architectural_rule', content: 'Never auto-approve run_command' }, root);
  const prompt = 'You are the HYSA assistant.';
  const out = injectWorkspaceMemory(prompt, root);
  assert.ok(out.startsWith(prompt));
  assert.ok(out.includes(MEMORY_BLOCK_TITLE));
  assert.ok(out.includes('Architectural Rules: Never auto-approve run_command'));
  assert.ok(out.endsWith('Never auto-approve run_command'));
});

test('injection: readWorkspaceMemory round-trips a user-written file', () => {
  const root = makeTempRoot('roundtrip');
  const memory = {
    projectName: 'Demo',
    techStack: ['Go', 'Postgres'],
    architecturalDecisions: ['Event sourcing'],
    resolvedIssues: [{ issue: 'N+1 query', solution: 'Add index', date: '2026-08-30' }],
    customPreferences: ['Short replies'],
  };
  saveWorkspaceMemory(memory, root);
  assert.deepEqual(readWorkspaceMemory(root), memory);
  assert.ok(buildWorkspaceMemoryBlock(readWorkspaceMemory(root)).includes('Project Stack: Go, Postgres'));
});

test('tool: update_workspace_memory appends resolved bug and reports ok', async () => {
  const root = makeTempRoot('tool');
  const result = await updateWorkspaceMemoryTool.run(
    {
      type: 'resolved_bug',
      issue: '401 on live benchmark',
      solution: 'Export router API keys from .env before run',
      date: '2026-09-05',
    },
    { cwd: root, source: 'test' },
  );
  assert.equal(result.ok, true);
  const memory = readWorkspaceMemory(root);
  assert.equal(memory.resolvedIssues.length, 1);
  assert.equal(memory.resolvedIssues[0].issue, '401 on live benchmark');
  assert.ok(result.summary.includes('resolved_bug'));
  assert.ok(result.summary.includes('memory.json'));
});

test('tool: rejects unknown type and dry-run does not write', async () => {
  const root = makeTempRoot('tool-dry');
  const bad = await updateWorkspaceMemoryTool.run({ type: 'reset' as any, content: 'x' }, { cwd: root, source: 'test' });
  assert.equal(bad.ok, false);
  assert.equal(existsSync(join(root, '.hysa', 'memory.json')), false);

  const dry = await updateWorkspaceMemoryTool.run(
    { type: 'architectural_rule', content: 'Keep single source of truth' },
    { cwd: root, dryRun: true, source: 'test' },
  );
  assert.equal(dry.ok, true);
  assert.equal(existsSync(join(root, '.hysa', 'memory.json')), false);
  assert.ok(dry.summary.includes('Dry run'));
});

test.after(cleanupTempRoots);