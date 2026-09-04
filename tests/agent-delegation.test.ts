import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { delegateTaskTool } from '../src/tools/delegate-task.js';

describe('Agent Delegation Engine', () => {
  it('should successfully run parallel tasks and compress context', async () => {
    const input = {
      tasks: [
        { id: 't1', role: 'researcher' as const, instruction: 'Scan src/ for basic types', state: 'pending' as const },
        { id: 't2', role: 'linter' as const, instruction: 'Check syntax rules', state: 'pending' as const }
      ]
    };
    
    // We execute the tool in a test context
    const result = await delegateTaskTool.run(input, { cwd: process.cwd(), source: 'test' });
    
    assert.ok(result.ok);
    assert.ok(result.summary.includes('Delegated 2 tasks concurrently'));
    assert.ok(result.summary.includes('[t1]'));
    assert.ok(result.summary.includes('[t2]'));
  });
});
