Write-Host "=== smoke:agent-delegation ===" -ForegroundColor Cyan

$testCmd = "npx tsx --test tests/agent-delegation.test.ts"
Write-Host "Running: $testCmd"

$process = Start-Process -FilePath "npx.cmd" -ArgumentList "tsx --test tests/agent-delegation.test.ts" -NoNewWindow -Wait -PassThru

if ($process.ExitCode -eq 0) {
    Write-Host "[OK] Parallel Sub-Agent Delegation test passed." -ForegroundColor Green
    Write-Host "=== smoke:agent-delegation PASSED ===" -ForegroundColor Green
    exit 0
} else {
    Write-Host "[FAIL] Parallel Sub-Agent Delegation test failed." -ForegroundColor Red
    Write-Host "=== smoke:agent-delegation FAILED ===" -ForegroundColor Red
    exit 1
}
