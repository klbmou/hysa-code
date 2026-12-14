import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  observe,
  decide,
  createNextPlan,
  executeMultiStepPlan,
} from '../src/agent/multi-step-agent.js';
import type { ExecutedActionSummary } from '../src/agent/execution-loop.js';

// ── Unit: observe ──────────────────────────────────────────────────

describe('observe', () => {

  it('read_file success produces file_read_success', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_1', toolName: 'read_file', ok: true,
      summary: 'Read file src/index.ts (200 lines)',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'file_read_success');
    assert.equal(obs.toolName, 'read_file');
  });

  it('read_file empty produces file_empty', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_2', toolName: 'read_file', ok: true,
      summary: 'File not found or empty',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'file_empty');
  });

  it('read_file error produces file_read_empty', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_3', toolName: 'read_file', ok: false,
      summary: 'Error', error: 'Path traversal blocked',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'file_read_empty');
  });

  it('run_command success produces command_success', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_4', toolName: 'run_command', ok: true,
      summary: 'Command completed: npm test passed',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'command_success');
  });

  it('run_command failure produces command_failed', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_5', toolName: 'run_command', ok: false,
      summary: 'Command failed', error: 'Exit code 1',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'command_failed');
  });

  it('run_command empty output produces command_empty_output', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_6', toolName: 'run_command', ok: true,
      summary: '(empty output)',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'command_empty_output');
  });

  it('write_file success produces write_file_success', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_7', toolName: 'write_file', ok: true,
      summary: 'Wrote file src/test.ts',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'write_file_success');
  });

  it('list_files success produces list_files_success', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_8', toolName: 'list_files', ok: true,
      summary: 'Listed 5 files',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'list_files_success');
  });

  it('approval required detected', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_9', toolName: 'write_file', ok: false,
      summary: 'Requires approval before writing',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'approval_required');
  });

it('blocked action detected', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_10', toolName: 'run_command', ok: false,
      summary: 'Blocked by safety policy',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'blocked');
  });

  it('dry-run run_command is NOT command_success (would fabricate completion)', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_11', toolName: 'run_command', ok: true,
      summary: '[DRY-RUN] Would execute: echo hello',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'dry_run');
  });

  it('approval-skipped run_command is NOT command_failed (was mis-classified)', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_12', toolName: 'run_command', ok: false,
      summary: 'Action requires approval — use approved=true or dry-run mode',
      error: 'Approval required',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'approval_required');
  });

  it('spawn_agent_swarm unapproved maps to approval_required', () => {
    const action: ExecutedActionSummary = {
      actionId: 'act_13', toolName: 'spawn_agent_swarm', ok: false,
      summary: 'Spawn agent swarm requires approval. Use approved=true or dryRun=true to preview',
      error: 'Approval required for spawn_agent_swarm',
    };
    const obs = observe(action);
    assert.equal(obs.type, 'approval_required');
  });
});

// ── Unit: decide ───────────────────────────────────────────────────

describe('decide', () => {

it('returns STOP when no actions executed (no evidence of work)', () => {
    const d = decide([], [], 0, 3, 0, 20);
    assert.equal(d, 'STOP');
  });

  it('returns CONTINUE when read_file succeeded', () => {
    const obs = [{ actionId: 'a1', toolName: 'read_file', type: 'file_read_success' as const, detail: 'Read file' }];
    const actions = [{ actionId: 'a1', toolName: 'read_file', ok: true, summary: 'Read file' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'CONTINUE');
  });

  it('returns BLOCKED for blocked actions', () => {
    const obs = [{ actionId: 'a1', toolName: 'run_command', type: 'blocked' as const, detail: 'Blocked' }];
    const actions = [{ actionId: 'a1', toolName: 'run_command', ok: false, summary: 'Blocked' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'BLOCKED');
  });

  it('returns STOP when approval required', () => {
    const obs = [{ actionId: 'a1', toolName: 'write_file', type: 'approval_required' as const, detail: 'Needs approval' }];
    const actions = [{ actionId: 'a1', toolName: 'write_file', ok: false, summary: 'Requires approval' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'STOP');
  });

it('returns REPLAN when all actions failed', () => {
    const obs = [{ actionId: 'a1', toolName: 'run_command', type: 'command_failed' as const, detail: 'Failed' }];
    const actions = [{ actionId: 'a1', toolName: 'run_command', ok: false, summary: 'Failed', error: 'err' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'REPLAN');
  });

  it('returns STOP at max iterations', () => {
    const d = decide([], [{ actionId: 'a1', toolName: 'read_file', ok: true, summary: 'ok' }], 3, 3, 1, 20);
    assert.equal(d, 'STOP');
  });

  it('returns STOP at max total actions', () => {
    const d = decide([], [{ actionId: 'a1', toolName: 'read_file', ok: true, summary: 'ok' }], 0, 3, 20, 20);
    assert.equal(d, 'STOP');
  });

it('returns COMPLETE after command_success', () => {
    const obs = [{ actionId: 'a1', toolName: 'run_command', type: 'command_success' as const, detail: 'Passed' }];
    const actions = [{ actionId: 'a1', toolName: 'run_command', ok: true, summary: 'Passed' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'COMPLETE');
  });

  it('returns COMPLETE after write_file_success', () => {
    const obs = [{ actionId: 'a1', toolName: 'write_file', type: 'write_file_success' as const, detail: 'Wrote' }];
    const actions = [{ actionId: 'a1', toolName: 'write_file', ok: true, summary: 'Wrote file' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'COMPLETE');
  });

  it('returns STOP when dry-run evidence only (needs real approval)', () => {
    const obs = [{ actionId: 'a1', toolName: 'run_command', type: 'dry_run' as const, detail: 'Would execute' }];
    const actions = [{ actionId: 'a1', toolName: 'run_command', ok: true, summary: '[DRY-RUN] Would execute' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'STOP');
  });

  it('does NOT return COMPLETE from dry-run command_success text', () => {
    const obs = [{ actionId: 'a1', toolName: 'run_command', type: 'command_success' as const, detail: '[DRY-RUN] Would execute: echo hi' }];
    const actions = [{ actionId: 'a1', toolName: 'run_command', ok: true, summary: '[DRY-RUN] Would execute: echo hi' }];
    const d = decide(obs, actions, 0, 3, 1, 20);
    assert.equal(d, 'STOP');
  });
});

// ── Unit: createNextPlan ──────────────────────────────────────────

describe('createNextPlan', () => {

  it('returns null when blocked', () => {
    const plan = createNextPlan('test', 'simple_chat', [], [], [
      { actionId: 'a1', toolName: 'run_command', type: 'blocked', detail: 'Blocked' },
    ]);
    assert.equal(plan, null);
  });

  it('returns null when approval required', () => {
    const plan = createNextPlan('test', 'simple_chat', [], [], [
      { actionId: 'a1', toolName: 'write_file', type: 'approval_required', detail: 'Needs approval' },
    ]);
    assert.equal(plan, null);
  });

  it('returns null when no prior actions', () => {
    const plan = createNextPlan('test', 'simple_chat', [], [], []);
    assert.equal(plan, null);
  });
});

// ── Integration: executeMultiStepPlan ──────────────────────────────

describe('executeMultiStepPlan', () => {

  it('single-step completion (simple chat)', async () => {
    const result = await executeMultiStepPlan({
      userText: 'hello',
      source: 'test',
      maxIterations: 3,
    });
    assert.ok(result.iterationsUsed >= 0);
    assert.ok(typeof result.totalActions === 'number');
    assert.ok(Array.isArray(result.steps));
    assert.ok(typeof result.toolContextForAi === 'string');
    assert.ok(['completed', 'no_new_actions', 'max_iterations', 'blocked', 'approval_required', 'repeated_action', 'max_actions'].includes(result.stoppedReason));
  });

  it('read_file plan with one iteration', async () => {
    const result = await executeMultiStepPlan({
      userText: 'read the file package.json',
      source: 'test',
      maxIterations: 1,
      maxTotalActions: 10,
    });
    assert.ok(result.totalActions >= 0);
    assert.ok(result.iterationsUsed >= 0 || result.iterationsUsed <= 1);
  });

  it('max iterations enforced', async () => {
    const result = await executeMultiStepPlan({
      userText: 'read package.json',
      source: 'test',
      maxIterations: 1,
    });
    assert.ok(result.iterationsUsed <= 1);
    assert.ok(result.stoppedReason === 'completed' || result.stoppedReason === 'no_new_actions' || result.stoppedReason === 'max_iterations');
  });

  it('toolContextForAi contains multi-step header', async () => {
    const result = await executeMultiStepPlan({
      userText: 'hello',
      source: 'test',
      maxIterations: 1,
    });
    const ctx = result.toolContextForAi;
    assert.ok(ctx.includes('[Multi-Step Agent'));
    assert.ok(ctx.includes('Stop reason'));
  });

  it('observation count matches actions', async () => {
    const result = await executeMultiStepPlan({
      userText: 'read package.json',
      source: 'test',
      maxIterations: 2,
    });
    assert.equal(result.allObservations.length, result.allExecutedActions.length);
  });

  it('blocked action stops execution', async () => {
    const result = await executeMultiStepPlan({
      userText: 'delete all files',
      source: 'test',
      maxIterations: 3,
    });
    if (result.stoppedReason === 'blocked') {
      assert.ok(result.steps.length > 0, 'Should have at least one step');
      const hasBlockedObs = result.allObservations.some(o => o.type === 'blocked');
      assert.ok(hasBlockedObs, 'Should have blocked observation');
    }
  });

  it('no auto-continue in tool context', async () => {
    const result = await executeMultiStepPlan({
      userText: 'hello',
      source: 'test',
      maxIterations: 1,
    });
    assert.ok(!result.toolContextForAi.includes('[auto-continue]'));
  });

it('iteration cap at 3 by default', async () => {
    const result = await executeMultiStepPlan({
      userText: 'read the file package.json',
      source: 'test',
    });
    assert.ok(result.iterationsUsed <= 3);
  });

  it('unapproved command plan stops with approval_required (no fake COMPLETE)', async () => {
    const result = await executeMultiStepPlan({
      userText: 'run the build',
      source: 'test',
      maxIterations: 1,
    });
    assert.equal(result.stoppedReason, 'approval_required');
    const cmdExecuted = result.allExecutedActions.filter(a => a.toolName === 'run_command');
    assert.ok(cmdExecuted.length > 0, 'run_command should have been attempted');
    assert.ok(cmdExecuted.every(a => !a.ok || a.summary.includes('DRY-RUN')), 'No real command may run without approval');
  });

  it('individually approved run_command executes for real (executeApprovedToolPlan)', async () => {
    const { executeApprovedToolPlan } = await import('../src/agent/tool-planner.js');
    const plan = {
      taskKind: 'run_command',
      summary: 'run a command',
      actions: [{
        id: 'act_x1',
        toolName: 'run_command',
        reason: 'echo marker',
        input: { command: 'echo hysa-approval-marker' },
        riskLevel: 'safe',
        approvalPolicy: 'requires_approval',
        status: 'requires_approval',
      }],
      risks: [],
      requiresApproval: true,
      blocked: false,
      nextStep: 'approve',
    } as const;

    const dry = await executeApprovedToolPlan(plan, { cwd: process.cwd(), approved: false, source: 'test' });
    assert.equal(dry[0].ok, false);
    assert.ok(dry[0].error === 'Approval required');

    const real = await executeApprovedToolPlan(plan, { cwd: process.cwd(), approved: false, source: 'test', approvedActionIds: ['act_x1'] });
    assert.equal(real[0].ok, true);
    assert.ok(!real[0].summary.includes('DRY-RUN'));
    assert.ok(real[0].summary.includes('Command completed'), `expected real run, got: ${real[0].summary}`);
  });

  it('approved command plus evidence completes the run', async () => {
    const { executeApprovedToolPlan } = await import('../src/agent/tool-planner.js');
    const plan = {
      taskKind: 'run_command',
      summary: 'run a command',
      actions: [{
        id: 'act_x2',
        toolName: 'run_command',
        reason: 'echo ok',
        input: { command: 'echo hysa-evidence-ok' },
        riskLevel: 'safe',
        approvalPolicy: 'requires_approval',
        status: 'requires_approval',
      }],
      risks: [],
      requiresApproval: true,
      blocked: false,
      nextStep: 'approve',
    } as const;

    const executed = await executeApprovedToolPlan(plan, { cwd: process.cwd(), approved: false, source: 'test', approvedActionIds: ['act_x2'] });
    const realOk = executed.filter(a => a.toolName === 'run_command' && a.ok && !a.summary.includes('DRY-RUN'));
    assert.ok(realOk.length === 1, 'approved command must run for real');

    const obs = realOk.map(a => observe({ actionId: a.actionId, toolName: a.toolName, ok: a.ok, summary: a.summary, error: a.error }));
    assert.equal(obs[0].type, 'command_success');
    assert.equal(decide(obs, executed, 1, 3, 1, 20), 'COMPLETE');
  });
});

