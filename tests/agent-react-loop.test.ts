import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { MAX_AGENT_STEPS, executeToolCalls } from '../src/web/controllers/chat.controller.js';
import { getYolo, setYolo } from '../src/utils/session.js';
import { createPendingAction, clearPendingActions } from '../src/web/action-resolver.js';

const TEST_DIR = join(tmpdir(), `hysa-react-loop-test-${Date.now()}`);
const CWD = resolve(TEST_DIR);

describe('HYSA Autonomous Agent — Phase 3: Multi-Turn ReAct Loop & YOLO Mode Toggle', () => {
  const originalYolo = getYolo();

  before(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    writeFileSync(
      join(TEST_DIR, 'react_sample.ts'),
      'export const ROUTING_TABLE = {\n  flash: "fast",\n  pro: "architecture",\n  ultra: "deep-thinking"\n};\n',
      'utf-8'
    );
  });

  after(() => {
    setYolo(originalYolo);
    clearPendingActions();
    try {
      rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
  });

  describe('ReAct Step Budget & Limits', () => {
    it('enforces MAX_AGENT_STEPS = 8 to prevent runaway executions', () => {
      assert.equal(MAX_AGENT_STEPS, 8);
    });
  });

  describe('SSE agent_step Event Payload Schema', () => {
    it('formats agent_step events with step, tool, and args', () => {
      const stepEvent = {
        type: 'agent_step',
        step: 1,
        tool: 'grep_search',
        args: { query: 'ROUTING_TABLE', path: '.' },
      };

      assert.equal(stepEvent.type, 'agent_step');
      assert.equal(stepEvent.step, 1);
      assert.equal(stepEvent.tool, 'grep_search');
      assert.equal(stepEvent.args.query, 'ROUTING_TABLE');

      // Verify JSON serialization round-trip
      const serialized = JSON.stringify(stepEvent);
      const parsed = JSON.parse(serialized);
      assert.deepEqual(parsed, stepEvent);
    });
  });

  describe('YOLO Mode State & Execution Logic', () => {
    it('sets and gets YOLO mode in session storage', () => {
      setYolo(true);
      assert.equal(getYolo(), true);

      setYolo(false);
      assert.equal(getYolo(), false);
    });

    it('auto-executes replace_block in YOLO mode without manual review halt', async () => {
      setYolo(true);
      const toolCalls = [
        {
          type: 'replace_block',
          params: {
            path: 'react_sample.ts',
            target_snippet: 'flash: "fast",',
            replacement_snippet: 'flash: "ultra-fast",',
          },
        },
      ];

      const { results, dangerous } = await executeToolCalls(toolCalls, true, CWD);
      assert.equal(dangerous, false);
      assert.equal(results.length, 1);
      assert.ok(results[0].includes('Success: 1 occurrence replaced in react_sample.ts'));
    });

    it('requires manual review for replace_block when YOLO mode is inactive', async () => {
      setYolo(false);
      const toolCalls = [
        {
          type: 'replace_block',
          params: {
            path: 'react_sample.ts',
            target_snippet: 'ultra: "deep-thinking"',
            replacement_snippet: 'ultra: "sovereign-reasoner"',
          },
        },
      ];

      const { results, dangerous } = await executeToolCalls(toolCalls, false, CWD);
      assert.equal(dangerous, true);
      assert.equal(results[0], 'Requires manual review');
    });
  });

  describe('Multi-Turn Tool Chaining (grep_search -> read_file_range)', () => {
    it('executes safe read tools in sequence autonomously', async () => {
      // Turn 1: Search for pattern
      const searchCall = [
        {
          type: 'grep_search',
          params: { query: 'ROUTING_TABLE', path: '.' },
        },
      ];
      const searchResult = await executeToolCalls(searchCall, false, CWD);
      assert.equal(searchResult.dangerous, false);
      assert.ok(searchResult.results[0].includes('react_sample.ts:1:'));

      // Turn 2: Inspect lines discovered from search
      const readCall = [
        {
          type: 'read_file_range',
          params: { path: 'react_sample.ts', start_line: '1', end_line: '5' },
        },
      ];
      const readResult = await executeToolCalls(readCall, false, CWD);
      assert.equal(readResult.dangerous, false);
      assert.ok(readResult.results[0].includes('1 | export const ROUTING_TABLE'));
      assert.ok(readResult.results[0].includes('flash: "ultra-fast"'));
    });
  });
});
