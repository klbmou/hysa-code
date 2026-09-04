import { test } from 'node:test';
import assert from 'node:assert';
import { TaskGraphOrchestrator } from '../src/agent/delegation.js';
import type { SubAgentTask } from '../src/agent/types.js';

// Mock executeMultiStepPlan so we don't actually call AI in this deterministic test
import * as multiStepModule from '../src/agent/multi-step-agent.js';

test('TaskGraphOrchestrator resolves dependencies correctly', async (t) => {
  const orchestrator = new TaskGraphOrchestrator();
  const executionOrder: string[] = [];

  // Mocking executeMultiStepPlan
  (multiStepModule as any).executeMultiStepPlan = async (input: any) => {
    // Extract task ID from role roughly
    const roleMatch = input.userText.match(/\[Role: (.*?)\]/);
    if (roleMatch) executionOrder.push(roleMatch[1]);

    // Simulate delay
    await new Promise(r => setTimeout(r, 50));

    return {
      stoppedReason: 'completed',
      allExecutedActions: [],
      toolContextForAi: 'mocked context',
      iterationsUsed: 1
    };
  };

  const tasks: SubAgentTask[] = [
    { id: 'task-1', role: 'researcher-1', instruction: 'do task 1', state: 'pending' },
    { id: 'task-2', role: 'researcher-2', instruction: 'do task 2', state: 'pending' },
    { id: 'task-3', role: 'summarizer', instruction: 'do task 3', dependencies: ['task-1', 'task-2'], state: 'pending' },
  ];

  const results = await orchestrator.executeGraph(tasks);
  
  assert.strictEqual(results.length, 3, 'Should execute 3 tasks');
  assert.ok(results.every(r => r.success), 'All tasks should succeed');

  // Verify execution order
  assert.ok(executionOrder.indexOf('summarizer') > executionOrder.indexOf('researcher-1'), 'summarizer must run after researcher-1');
  assert.ok(executionOrder.indexOf('summarizer') > executionOrder.indexOf('researcher-2'), 'summarizer must run after researcher-2');
});

test('TaskGraphOrchestrator fails dependent tasks if dependency fails', async (t) => {
  const orchestrator = new TaskGraphOrchestrator();

  (multiStepModule as any).executeMultiStepPlan = async (input: any) => {
    if (input.userText.includes('failer')) {
      return { stoppedReason: 'max_iterations' }; // acts as failure since success checks for 'completed'
    }
    return { stoppedReason: 'completed', allExecutedActions: [], toolContextForAi: 'mock', iterationsUsed: 1 };
  };

  const tasks: SubAgentTask[] = [
    { id: 't1', role: 'failer', instruction: 'will fail', state: 'pending' },
    { id: 't2', role: 'dependent', instruction: 'will be skipped', dependencies: ['t1'], state: 'pending' }
  ];

  const results = await orchestrator.executeGraph(tasks);
  
  const failerRes = results.find(r => r.taskId === 't1');
  const depRes = results.find(r => r.taskId === 't2');

  assert.strictEqual(failerRes?.success, false);
  assert.strictEqual(depRes?.success, false);
  assert.ok(depRes?.error?.includes('Dependency t1 failed'), 'Should contain specific dependency failure message');
});
