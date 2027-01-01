import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runCommandTool } from '../src/tools/run-command.js';

describe('run_command exit code', () => {
  it('reports non-zero exit code as failure', async () => {
    const cmd = process.platform === 'win32' ? 'cmd /c exit 1' : 'sh -c "exit 1"';
    const result = await runCommandTool.run({ command: cmd }, { cwd: process.cwd(), approved: true, source: 'test' } as any);
    assert.equal(result.ok, false);
    assert.equal(result.output?.exitCode, 1);
  });
});
