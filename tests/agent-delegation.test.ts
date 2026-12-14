import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnAgentSwarmTool } from '../src/tools/spawn-agent-swarm.js';
import type { SubAgentTask } from '../src/agent/types.js';

const tasks: SubAgentTask[] = [
  { id: 't1', role: 'researcher', instruction: 'Scan src/ for basic types', state: 'pending' },
  { id: 't2', role: 'linter', instruction: 'Check syntax rules', state: 'pending' },
];

describe('Agent Delegation Engine', () => {
  it('previews the swarm in dry-run mode without executing', async () => {
    const result = await spawnAgentSwarmTool.run(
      { tasks },
      { cwd: process.cwd(), source: 'test', dryRun: true },
    );

    assert.ok(result.ok);
    assert.ok(result.summary.includes('DRY-RUN'));
    assert.ok(result.summary.includes('2 agents'));
  });

  it('requires explicit approval before executing', async () => {
    const result = await spawnAgentSwarmTool.run(
      { tasks },
      { cwd: process.cwd(), source: 'test' },
    );

    assert.equal(result.ok, false);
    assert.equal(result.requiresApproval, true);
  });

  it('rejects an empty task list', async () => {
    const result = await spawnAgentSwarmTool.run(
      { tasks: [] },
      { cwd: process.cwd(), source: 'test', approved: true },
    );

    assert.equal(result.ok, false);
  });

  it('runs the delegation graph through the approved tool and reports each task', async () => {
    const result = await spawnAgentSwarmTool.run(
      { tasks },
      { cwd: process.cwd(), source: 'test', approved: true },
    );

    assert.ok(result.ok);
    assert.ok(result.summary.includes('Executed graph of 2 agents'));
    assert.ok(result.summary.includes('[t1]'));
    assert.ok(result.summary.includes('[t2]'));
  });
});
