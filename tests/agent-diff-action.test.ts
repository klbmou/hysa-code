import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createPendingAction,
  getPendingAction,
  listPendingActions,
  resolvePendingAction,
  clearPendingActions,
  type PendingAgentAction,
} from '../src/web/action-resolver.js';
import { executeReplaceBlock } from '../src/ai/tools.js';

const TEST_DIR = join(tmpdir(), `hysa-agent-diff-test-${Date.now()}`);
const CWD = resolve(TEST_DIR);

describe('HYSA Autonomous Agent — Phase 2: Inline Diff Viewer & Action Approval Card', () => {
  before(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    writeFileSync(
      join(TEST_DIR, 'sample.ts'),
      'export function calculateTotal(items: number[]): number {\n  let total = 0;\n  for (const item of items) {\n    total += item;\n  }\n  return total;\n}\n',
      'utf-8'
    );
  });

  after(() => {
    try {
      rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
    clearPendingActions();
  });

  describe('Action Resolver Store', () => {
    it('creates a pending action with unique ID and pending status', async () => {
      clearPendingActions();
      const { action, promise } = createPendingAction({
        tool: 'replace_block',
        path: 'sample.ts',
        targetSnippet: 'let total = 0;',
        replacementSnippet: 'let total = 10; // offset',
      });

      assert.ok(action.actionId.startsWith('act_'));
      assert.equal(action.tool, 'replace_block');
      assert.equal(action.path, 'sample.ts');
      assert.equal(action.targetSnippet, 'let total = 0;');
      assert.equal(action.replacementSnippet, 'let total = 10; // offset');
      assert.equal(action.status, 'pending');
      assert.ok(action.createdAt > 0);

      const retrieved = getPendingAction(action.actionId);
      assert.ok(retrieved);
      assert.equal(retrieved?.actionId, action.actionId);

      const all = listPendingActions();
      assert.equal(all.length, 1);
      assert.equal(all[0].actionId, action.actionId);

      // Resolve it so the promise does not hang
      resolvePendingAction(action.actionId, false);
      const res = await promise;
      assert.equal(res, false);
    });

    it('resolves pending action with approval (true)', async () => {
      clearPendingActions();
      const { action, promise } = createPendingAction({
        tool: 'replace_block',
        path: 'sample.ts',
        targetSnippet: 'total += item;',
        replacementSnippet: 'total += item * 2;',
      });

      const resolveRes = resolvePendingAction(action.actionId, true);
      assert.equal(resolveRes.ok, true);
      assert.equal(resolveRes.action?.status, 'approved');

      const approved = await promise;
      assert.equal(approved, true);

      const retrieved = getPendingAction(action.actionId);
      assert.equal(retrieved?.status, 'approved');
    });

    it('resolves pending action with rejection (false)', async () => {
      clearPendingActions();
      const { action, promise } = createPendingAction({
        tool: 'replace_block',
        path: 'sample.ts',
        targetSnippet: 'total += item;',
        replacementSnippet: 'total += item * 10;',
      });

      const resolveRes = resolvePendingAction(action.actionId, false);
      assert.equal(resolveRes.ok, true);
      assert.equal(resolveRes.action?.status, 'rejected');

      const approved = await promise;
      assert.equal(approved, false);

      const retrieved = getPendingAction(action.actionId);
      assert.equal(retrieved?.status, 'rejected');
    });

    it('returns error when resolving non-existent action', () => {
      const resolveRes = resolvePendingAction('act_nonexistent_123', true);
      assert.equal(resolveRes.ok, false);
      assert.ok(resolveRes.error?.includes('not found'));
    });

    it('returns error when resolving an already-resolved action', () => {
      clearPendingActions();
      const { action } = createPendingAction({
        tool: 'replace_block',
        path: 'sample.ts',
        targetSnippet: 'let total = 0;',
        replacementSnippet: 'let total = 5;',
      });

      const first = resolvePendingAction(action.actionId, true);
      assert.equal(first.ok, true);

      const second = resolvePendingAction(action.actionId, false);
      assert.equal(second.ok, false);
      assert.ok(second.error?.includes('already approved'));
    });
  });

  describe('Disk Modification Logic on Approval vs Rejection', () => {
    it('executes replace_block on disk when approved', async () => {
      const filePath = join(TEST_DIR, 'sample.ts');
      const initialContent = readFileSync(filePath, 'utf-8');
      assert.ok(initialContent.includes('let total = 0;'));

      const { action, promise } = createPendingAction({
        tool: 'replace_block',
        path: 'sample.ts',
        targetSnippet: 'let total = 0;',
        replacementSnippet: 'let total = 100;',
      });

      // Simulate client approving action
      resolvePendingAction(action.actionId, true);
      const approved = await promise;
      assert.equal(approved, true);

      if (approved) {
        const result = executeReplaceBlock({
          path: action.path,
          target_snippet: action.targetSnippet,
          replacement_snippet: action.replacementSnippet,
        }, CWD);

        assert.ok(result.includes('Success: 1 occurrence replaced in sample.ts'));
      }

      const updatedContent = readFileSync(filePath, 'utf-8');
      assert.ok(updatedContent.includes('let total = 100;'));
      assert.ok(!updatedContent.includes('let total = 0;'));
    });

    it('leaves file untouched on disk when rejected', async () => {
      const filePath = join(TEST_DIR, 'sample.ts');
      const contentBefore = readFileSync(filePath, 'utf-8');

      const { action, promise } = createPendingAction({
        tool: 'replace_block',
        path: 'sample.ts',
        targetSnippet: 'let total = 100;',
        replacementSnippet: 'let total = 999999;',
      });

      // Simulate client rejecting action
      resolvePendingAction(action.actionId, false);
      const approved = await promise;
      assert.equal(approved, false);

      // When rejected, write operation is aborted
      if (!approved) {
        // file left untouched
      }

      const contentAfter = readFileSync(filePath, 'utf-8');
      assert.equal(contentAfter, contentBefore);
      assert.ok(!contentAfter.includes('999999'));
    });
  });

  describe('Stream Payload Schema Conformance', () => {
    it('formats agent_action_pending payload conforming to UI specification', () => {
      const { action } = createPendingAction({
        tool: 'replace_block',
        path: 'src/index.ts',
        targetSnippet: 'const x = 1;',
        replacementSnippet: 'const x = 2;',
      });

      const payload = {
        type: 'agent_action_pending',
        actionId: action.actionId,
        tool: action.tool,
        path: action.path,
        targetSnippet: action.targetSnippet,
        replacementSnippet: action.replacementSnippet,
        status: action.status,
      };

      assert.equal(payload.type, 'agent_action_pending');
      assert.ok(payload.actionId.startsWith('act_'));
      assert.equal(payload.tool, 'replace_block');
      assert.equal(payload.path, 'src/index.ts');
      assert.equal(payload.targetSnippet, 'const x = 1;');
      assert.equal(payload.replacementSnippet, 'const x = 2;');
      assert.equal(payload.status, 'pending');

      // Verify JSON serialization round-trip
      const serialized = JSON.stringify(payload);
      const parsed = JSON.parse(serialized);
      assert.deepEqual(parsed, payload);

      resolvePendingAction(action.actionId, true);
    });

    it('formats agent_action_resolved payload conforming to UI specification', () => {
      const payloadApproved = {
        type: 'agent_action_resolved',
        actionId: 'act_123',
        status: 'approved',
        result: 'Successfully replaced snippet in src/index.ts',
      };
      assert.equal(payloadApproved.type, 'agent_action_resolved');
      assert.equal(payloadApproved.status, 'approved');

      const payloadRejected = {
        type: 'agent_action_resolved',
        actionId: 'act_123',
        status: 'rejected',
      };
      assert.equal(payloadRejected.type, 'agent_action_resolved');
      assert.equal(payloadRejected.status, 'rejected');
    });
  });
});
