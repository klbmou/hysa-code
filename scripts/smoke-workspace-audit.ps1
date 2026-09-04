$ErrorActionPreference = "Stop"

Write-Host "=== smoke:workspace-audit ===" -ForegroundColor Cyan

$tempScript = @'
import { workspaceAuditTool } from './src/tools/workspace-audit.js';

async function run() {
  try {
    const result = await workspaceAuditTool.run({}, { cwd: process.cwd() } as any);
    
    if (!result.ok) {
      throw new Error('workspaceAuditTool returned ok: false');
    }

    if (!result.summary.includes('Workspace Health Audit')) {
      throw new Error('Summary is missing title');
    }
    
    if (!result.summary.includes('Total Tracked Files')) {
      throw new Error('Summary is missing file count');
    }

    console.log(result.summary);
    console.log('[OK] Workspace audit successfully executed across the live repository.');
    process.exit(0);
  } catch (err) {
    console.error('[FAIL] Workspace audit failed: ' + err.message);
    process.exit(1);
  }
}

run();
'@

$tempFile = "smoke-workspace-audit.temp.ts"
Set-Content -Path $tempFile -Value $tempScript

& .\node_modules\.bin\tsx $tempFile
$code = $LASTEXITCODE

Remove-Item $tempFile -Force -ErrorAction SilentlyContinue

if ($code -ne 0) {
  Write-Host "=== smoke:workspace-audit FAILED ($code) ===" -ForegroundColor Red
  exit 1
}

Write-Host "=== smoke:workspace-audit PASSED ===" -ForegroundColor Green
exit 0
