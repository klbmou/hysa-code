$ErrorActionPreference = "Stop"

Write-Host "=== smoke:auto-patch ===" -ForegroundColor Cyan

$tempScript = @'
import { attemptAutoFix } from './src/tools/auto-fix.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { applyPatchTool } from './src/tools/apply-patch.js';

async function run() {
  const dummyFile = 'dummy-smoke.js';
  writeFileSync(dummyFile, 'function sum(a, b) {\n  return a - b;\n}\n');

  const { TaskGraphOrchestrator } = await import('./src/agent/delegation.js');
  (TaskGraphOrchestrator.prototype as any).executeGraph = async (tasks: any[]) => {
    const patchTask = tasks.find(t => t.role === 'coder');
    if (patchTask) {
      await applyPatchTool.run({
        filePath: dummyFile,
        diff: `
--- dummy-smoke.js
+++ dummy-smoke.js
@@ -1,3 +1,3 @@
 function sum(a, b) {
-  return a - b;
+  return a + b;
 }
`
      }, { cwd: process.cwd() } as any);

      return [
        { taskId: 'research', success: true, role: 'debugger', summarizedContext: 'Found error', iterationsUsed: 1 },
        { taskId: 'patch', success: true, role: 'coder', summarizedContext: 'Patched', iterationsUsed: 1 }
      ];
    }
    return [];
  };

  try {
    const result = await attemptAutoFix(
      'AssertionError: sum(1, 2) expected 3 but got -1\n  at dummy-smoke.js:2:10',
      { id: '1', type: 'execute_command', params: { command: 'node test.js' } },
      {} as any,
      process.cwd(),
      'Please fix the bug',
      { attempts: 0, lastErrorHash: '' },
      () => ({ stdout: 'Success', stderr: '' })
    );

    const newContent = readFileSync(dummyFile, 'utf8');
    if (!newContent.includes('a + b')) throw new Error('File was not patched correctly');
    if (!result.fixed) throw new Error('attemptAutoFix did not return fixed: true');

    console.log('[OK] Auto-fix swarm successfully patched the file.');
    process.exit(0);
  } catch (err) {
    console.error('[FAIL] Auto-patch failed: ' + err.message);
    process.exit(1);
  } finally {
    import('node:fs').then(fs => fs.unlinkSync(dummyFile)).catch(() => {});
  }
}

run();
'@

$tempFile = "smoke-auto-patch.temp.ts"
Set-Content -Path $tempFile -Value $tempScript

& .\node_modules\.bin\tsx $tempFile
$code = $LASTEXITCODE

Remove-Item $tempFile -Force -ErrorAction SilentlyContinue

if ($code -ne 0) {
  Write-Host "=== smoke:auto-patch FAILED ($code) ===" -ForegroundColor Red
  exit 1
}

Write-Host "=== smoke:auto-patch PASSED ===" -ForegroundColor Green
exit 0
