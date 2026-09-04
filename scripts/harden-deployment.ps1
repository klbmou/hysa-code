Write-Host "=== Phase 4: Hardening & Deployment Audit ===" -ForegroundColor Cyan

Write-Host "1. Validating TypeScript (npm run check)..."
npm run check
if ($LASTEXITCODE -ne 0) { throw "TypeScript validation failed!" }

Write-Host "2. Running Production Server Build..."
npm run build
if ($LASTEXITCODE -ne 0) { throw "Production build failed!" }

Write-Host "3. Securing unused routes..."
if (Test-Path "src/web/routes") { 
    Remove-Item -Recurse -Force "src/web/routes" 
    Write-Host "Removed src/web/routes/"
}

Write-Host "4. Running full test suite..."
$testProcess = Start-Process -FilePath "npx.cmd" -ArgumentList "tsx --test tests/*.test.ts" -NoNewWindow -Wait -PassThru
if ($testProcess.ExitCode -ne 0) { throw "Test suite failed!" }

Write-Host "[OK] System Hardened. Deployment Ready." -ForegroundColor Green
