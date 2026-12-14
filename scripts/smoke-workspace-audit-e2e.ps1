Write-Host "=== smoke:workspace-audit-e2e ==="

# 1. Test CLI Command
Write-Host "Testing 'hysa audit' CLI command..."
$cliOutput = npx tsx src/cli.ts audit
if ($cliOutput -match "Workspace Health Report") {
    Write-Host "[OK] CLI Audit successful" -ForegroundColor Green
} else {
    Write-Host "[FAIL] CLI Audit failed" -ForegroundColor Red
    Write-Host $cliOutput
    exit 1
}

Write-Host "=== smoke:workspace-audit-e2e PASSED ==="
exit 0
