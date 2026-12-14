import test from 'node:test';
import assert from 'node:assert';
import { resolve } from 'node:path';
import { parseToolCallsSafe } from '../src/ai/tools.js';

// We want to test if the tools are parsed correctly and if the CLI executes them correctly.
// But since the CLI uses interactive prompts, testing handleToolCall directly might block on `confirm()`.
// However, if we pass yolo = true, it will auto-approve and execute it.
// Wait, in `patch-cli.cjs`, I wrote `let approved = yolo;` and `if (!approved && risk !== 'safe') { confirm... }`
// The `delegate_task` tool is considered `safe` (actually, wait. Let's check its risk).
// To avoid importing inquirer which hangs, we can just test the parser for now, and rely on the fact that `handleToolCall` routes to the registry.

test('CLI Bridge - Parses Registry Tools', async (t) => {
  await t.test('should parse delegate_task from xml format', () => {
    const raw = `<tool_call>
<tool_name>delegate_task</tool_name>
{"taskDescription": "Test task", "agents": 2}
</tool_call>`;
    
    const result = parseToolCallsSafe(raw);
    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.calls.length, 1);
    assert.strictEqual(result.calls[0].type, 'delegate_task');
    assert.strictEqual(result.calls[0].params.taskDescription, 'Test task');
  });

  await t.test('should parse list_files from function style', () => {
    const raw = `list_files(dir="src")`;
    const result = parseToolCallsSafe(raw);
    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.calls.length, 1);
    assert.strictEqual(result.calls[0].type, 'list_files');
    assert.strictEqual(result.calls[0].params.dir, 'src');
  });
});
