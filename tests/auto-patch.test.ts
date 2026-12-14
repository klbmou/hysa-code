import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyPatchTool } from '../src/tools/apply-patch.js';

test('apply_patch tool properly applies valid diffs', async (t) => {
  const dummyFile = resolve(process.cwd(), 'dummy-test-patch.js');
  writeFileSync(dummyFile, 'function test() {\n  return 1;\n}\n');

  try {
    const validDiff = `
--- dummy-test-patch.js
+++ dummy-test-patch.js
@@ -1,3 +1,3 @@
 function test() {
-  return 1;
+  return 2;
 }
`;

    const result = await applyPatchTool.run({ filePath: 'dummy-test-patch.js', diff: validDiff }, { cwd: process.cwd() } as any);
    assert.strictEqual(result.ok, true);

    const newContent = readFileSync(dummyFile, 'utf8');
    assert.strictEqual(newContent, 'function test() {\n  return 2;\n}\n');
  } finally {
    import('node:fs').then(fs => fs.unlinkSync(dummyFile)).catch(() => {});
  }
});

test('apply_patch tool rejects invalid diffs', async (t) => {
  const dummyFile = resolve(process.cwd(), 'dummy-test-patch2.js');
  writeFileSync(dummyFile, 'function test() {\n  return 1;\n}\n');

  try {
    const invalidDiff = `
--- dummy-test-patch2.js
+++ dummy-test-patch2.js
@@ -1,3 +1,3 @@
 function invalid() {
-  return 1;
+  return 2;
 }
`;

    const result = await applyPatchTool.run({ filePath: 'dummy-test-patch2.js', diff: invalidDiff }, { cwd: process.cwd() } as any);
    assert.strictEqual(result.ok, false);
    assert.ok(result.summary.includes('Failed to apply patch'));
  } finally {
    import('node:fs').then(fs => fs.unlinkSync(dummyFile)).catch(() => {});
  }
});
