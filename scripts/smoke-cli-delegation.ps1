Write-Host "=== smoke:cli-delegation ===" -ForegroundColor Cyan

Write-Host "Running CLI Bridge parsing tests..."
$testProcess = Start-Process -FilePath "npx.cmd" -ArgumentList "tsx --test tests/cli-delegation.test.ts" -NoNewWindow -Wait -PassThru
if ($testProcess.ExitCode -ne 0) { 
    Write-Host "[FAIL] CLI Bridge tests failed" -ForegroundColor Red
    exit 1 
}
Write-Host "[OK] CLI Bridge tests passed" -ForegroundColor Green

Write-Host "=== smoke:cli-delegation PASSED ===" -ForegroundColor Green
exit 0
