import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  executeWriteFile,
  executeToolCall,
  SOVEREIGN_TOOL_DEFINITIONS,
  getOpenAIToolSchemas,
  getGeminiToolDeclarations,
  PROTECTED_FILE_MESSAGE,
} from '../src/ai/tools.js';
import {
  getActiveWorkspaceRoot,
  setActiveWorkspaceRoot,
  getWorkspaceInfo,
  clearActiveWorkspace,
} from '../src/web/workspace.js';
import {
  createPendingAction,
  resolvePendingAction,
  getPendingAction,
  clearPendingActions,
} from '../src/web/action-resolver.js';

const TEST_DIR = join(tmpdir(), `hysa-agent-workspace-test-${Date.now()}`);
const CWD = resolve(TEST_DIR);

describe('HYSA Desktop Evolution — Phase 4: Write Tool & Workspace Management', () => {
  before(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    mkdirSync(join(TEST_DIR, 'src'), { recursive: true });
  });

  after(() => {
    try {
      rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
  });

  describe('1. Sovereign File Creation Tool (executeWriteFile)', () => {
    it('creates a new file with content in cwd', () => {
      const result = executeWriteFile({
        path: 'src/hello.ts',
        content: 'export const hello = "world";',
      }, CWD);

      assert.match(result, /\[Success: wrote \d+ bytes to src\/hello\.ts\]/);
      const filePath = join(CWD, 'src/hello.ts');
      assert.ok(existsSync(filePath));
      assert.equal(readFileSync(filePath, 'utf-8'), 'export const hello = "world";');
    });

    it('automatically creates deeply nested parent directories', () => {
      const result = executeWriteFile({
        path: 'deep/nested/folder/structure/module.ts',
        content: 'export const deep = true;',
      }, CWD);

      assert.match(result, /\[Success: wrote \d+ bytes to deep\/nested\/folder\/structure\/module\.ts\]/);
      const filePath = join(CWD, 'deep/nested/folder/structure/module.ts');
      assert.ok(existsSync(filePath));
      assert.equal(readFileSync(filePath, 'utf-8'), 'export const deep = true;');
    });

    it('overwrites an existing file cleanly', () => {
      const filePath = join(CWD, 'src/overwrite-me.txt');
      writeFileSync(filePath, 'original content', 'utf-8');

      const result = executeWriteFile({
        path: 'src/overwrite-me.txt',
        content: 'updated new content',
      }, CWD);

      assert.match(result, /\[Success: wrote \d+ bytes to src\/overwrite-me\.txt\]/);
      assert.equal(readFileSync(filePath, 'utf-8'), 'updated new content');
    });

    it('blocks path traversal attempts escaping cwd', () => {
      const result = executeWriteFile({
        path: '../../escaped.txt',
        content: 'evil payload',
      }, CWD);

      assert.match(result, /Error: Path ".*" is outside the working directory/);
    });

    it('blocks protected files (.env, secret files)', () => {
      const result = executeWriteFile({
        path: '.env',
        content: 'SECRET_KEY=12345',
      }, CWD);

      assert.equal(result, PROTECTED_FILE_MESSAGE);
    });

    it('returns error when path parameter is missing', () => {
      const result = executeWriteFile({
        content: 'some text',
      }, CWD);

      assert.equal(result, 'Error: missing path parameter');
    });

    it('handles alternative parameter aliases (filePath, newContent)', () => {
      const result = executeWriteFile({
        filePath: 'src/alias-test.txt',
        newContent: 'alias content',
      }, CWD);

      assert.match(result, /\[Success: wrote \d+ bytes to src\/alias-test\.txt\]/);
      assert.equal(readFileSync(join(CWD, 'src/alias-test.txt'), 'utf-8'), 'alias content');
    });
  });

  describe('2. Tool Registration & Dual Schemas', () => {
    it('registers write_file in SOVEREIGN_TOOL_DEFINITIONS', () => {
      const def = SOVEREIGN_TOOL_DEFINITIONS.find(t => t.name === 'write_file');
      assert.ok(def, 'write_file definition missing from SOVEREIGN_TOOL_DEFINITIONS');
      assert.deepEqual(def?.parameters.required, ['path', 'content']);
      assert.ok(def?.parameters.properties.path);
      assert.ok(def?.parameters.properties.content);
    });

    it('exports write_file in getOpenAIToolSchemas()', () => {
      const schemas = getOpenAIToolSchemas();
      const wf = schemas.find(s => s.function.name === 'write_file');
      assert.ok(wf);
      assert.equal(wf?.type, 'function');
      assert.deepEqual(wf?.function.parameters.required, ['path', 'content']);
    });

    it('exports write_file in getGeminiToolDeclarations()', () => {
      const decls = getGeminiToolDeclarations();
      const wf = decls.find(d => d.name === 'write_file');
      assert.ok(wf);
      assert.equal(wf?.parameters.type, 'OBJECT');
      assert.deepEqual(wf?.parameters.required, ['path', 'content']);
      assert.equal(wf?.parameters.properties.path.type, 'STRING');
      assert.equal(wf?.parameters.properties.content.type, 'STRING');
    });

    it('dispatches write_file through executeToolCall()', async () => {
      const result = await executeToolCall({
        type: 'write_file' as any,
        params: {
          path: 'src/dispatch.txt',
          content: 'dispatched via executeToolCall',
        },
      }, CWD);

      assert.match(result, /\[Success: wrote \d+ bytes to src\/dispatch\.txt\]/);
      assert.equal(readFileSync(join(CWD, 'src/dispatch.txt'), 'utf-8'), 'dispatched via executeToolCall');
    });
  });

  describe('3. Workspace State Management (workspace.ts)', () => {
    const originalRoot = getActiveWorkspaceRoot();

    after(() => {
      setActiveWorkspaceRoot(originalRoot);
    });

    it('returns current workspace root', () => {
      const root = getActiveWorkspaceRoot();
      assert.ok(typeof root === 'string');
      assert.ok(root.length > 0);
    });

    it('updates active workspace root on valid directory', () => {
      const target = resolve(TEST_DIR);
      const res = setActiveWorkspaceRoot(target);
      assert.equal(res.ok, true);
      assert.equal(res.path, target);
      assert.equal(getActiveWorkspaceRoot(), target);
    });

    it('rejects non-existent folder paths', () => {
      const prev = getActiveWorkspaceRoot();
      const res = setActiveWorkspaceRoot(join(TEST_DIR, 'does-not-exist-xyz'));
      assert.equal(res.ok, false);
      assert.match(res.error || '', /does not exist/);
      assert.equal(getActiveWorkspaceRoot(), prev);
    });

    it('rejects files as workspace roots', () => {
      const filePath = join(CWD, 'src/hello.ts');
      const prev = getActiveWorkspaceRoot();
      const res = setActiveWorkspaceRoot(filePath);
      assert.equal(res.ok, false);
      assert.match(res.error || '', /not a directory/);
      assert.equal(getActiveWorkspaceRoot(), prev);
    });

    it('returns empty unselected state when cleared', () => {
      clearActiveWorkspace();
      const info = getWorkspaceInfo();
      assert.equal(info.ok, true);
      assert.equal(info.path, null);
      assert.equal(info.name, '');
      assert.equal(info.selected, false);
    });

    it('returns workspace info object after folder selection', () => {
      const target = resolve(TEST_DIR);
      setActiveWorkspaceRoot(target);
      const info = getWorkspaceInfo();
      assert.equal(info.ok, true);
      assert.equal(info.path, target);
      assert.ok(info.name);
      assert.equal(info.selected, true);
    });
  });

  describe('4. Action Resolver for write_file', () => {
    before(() => {
      clearPendingActions();
    });

    it('creates a pending action for write_file', () => {
      const { action, promise } = createPendingAction({
        tool: 'write_file',
        path: 'src/new-component.tsx',
        targetSnippet: '',
        replacementSnippet: 'export default function Component() { return null; }',
      });

      assert.ok(action.actionId.startsWith('act_'));
      assert.equal(action.tool, 'write_file');
      assert.equal(action.path, 'src/new-component.tsx');
      assert.equal(action.status, 'pending');
      assert.equal(action.targetSnippet, '');
      assert.equal(action.replacementSnippet, 'export default function Component() { return null; }');

      const retrieved = getPendingAction(action.actionId);
      assert.equal(retrieved?.actionId, action.actionId);
    });

    it('resolves pending action with approval', async () => {
      const { action, promise } = createPendingAction({
        tool: 'write_file',
        path: 'src/approved.ts',
        targetSnippet: '',
        replacementSnippet: 'const approved = true;',
      });

      const res = resolvePendingAction(action.actionId, true);
      assert.equal(res.ok, true);
      assert.equal(res.action?.status, 'approved');

      const approved = await promise;
      assert.equal(approved, true);
    });

    it('resolves pending action with rejection', async () => {
      const { action, promise } = createPendingAction({
        tool: 'write_file',
        path: 'src/rejected.ts',
        targetSnippet: '',
        replacementSnippet: 'const rejected = true;',
      });

      const res = resolvePendingAction(action.actionId, false);
      assert.equal(res.ok, true);
      assert.equal(res.action?.status, 'rejected');

      const approved = await promise;
      assert.equal(approved, false);
    });
  });
});
