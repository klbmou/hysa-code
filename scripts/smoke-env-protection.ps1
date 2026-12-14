#Requires -Version 5.1
# smoke-env-protection.ps1 - Verify 9Router API key persistence and env-file protection.
# Invariant guaranteed by CI: .env / .env.local exist, hold a real key, are gitignored,
# are blocked by the agent tool safety layer, and no script may delete/overwrite them.

$script:exitCode = 0
function Write-Result($check, $result) {
  if ($result -eq 'OK') { Write-Host "  [OK] $check" -ForegroundColor Green }
  else { Write-Host "  [FAIL] $check" -ForegroundColor Red; $script:exitCode = 1 }
}

Write-Host "=== smoke:env-protection ===" -ForegroundColor Cyan
. (Join-Path $PSScriptRoot "lib\protect-env.ps1")
$root = (Get-Item -Path ".").FullName
$envFile = Join-Path $root ".env"
$envLocal = Join-Path $root ".env.local"

# 1. Both env files exist
Write-Host "`n--- File presence ---" -ForegroundColor Yellow
Write-Result ".env exists at project root" $(if (Test-Path -LiteralPath $envFile) { 'OK' } else { 'FAIL' })
Write-Result ".env.local exists at project root" $(if (Test-Path -LiteralPath $envLocal) { 'OK' } else { 'FAIL' })

# 2. Key persisted (non-placeholder) in both files
Write-Host "`n--- Key persistence ---" -ForegroundColor Yellow
Write-Result "NINEROUTER_API_KEY persisted in .env" $(if (Test-HysaEnvKeyPersisted $envFile 'NINEROUTER_API_KEY') { 'OK' } else { 'FAIL' })
Write-Result "NINEROUTER_API_KEY persisted in .env.local" $(if (Test-HysaEnvKeyPersisted $envLocal 'NINEROUTER_API_KEY') { 'OK' } else { 'FAIL' })
Write-Result "NINE_ROUTER_API_KEY alias persisted in .env.local" $(if (Test-HysaEnvKeyPersisted $envLocal 'NINE_ROUTER_API_KEY') { 'OK' } else { 'FAIL' })
Write-Result "API_KEY alias persisted in .env.local" $(if (Test-HysaEnvKeyPersisted $envLocal 'API_KEY') { 'OK' } else { 'FAIL' })
$hasUrl = Select-String -LiteralPath $envFile -Pattern '^\s*NINEROUTER_URL\s*=\s*\S' -Quiet
Write-Result "NINEROUTER_URL present in .env" $(if ($hasUrl) { 'OK' } else { 'FAIL' })

# 3. Both files are gitignored (key can never be committed)
Write-Host "`n--- Git ignore ---" -ForegroundColor Yellow
git check-ignore -q ".env"
$ignored1 = ($LASTEXITCODE -eq 0)
git check-ignore -q ".env.local"
$ignored2 = ($LASTEXITCODE -eq 0)
Write-Result ".env is git-ignored" $(if ($ignored1) { 'OK' } else { 'FAIL' })
Write-Result ".env.local is git-ignored" $(if ($ignored2) { 'OK' } else { 'FAIL' })

# 4. Agent tool safety layer blocks both files
Write-Host "`n--- Agent tool protection ---" -ForegroundColor Yellow
. (Join-Path $PSScriptRoot "lib\tsx-runner.ps1")
$tmpFile = Join-Path $env:TEMP "hysa-smoke-env-$([Guid]::NewGuid().ToString('N')).ts"
$projectRoot = $root.Replace('\', '/')
$lines = @(
  "import { isProtectedFilePath } from '$projectRoot/src/ai/tools.js';"
  'var p1 = isProtectedFilePath(".env");'
  'var p2 = isProtectedFilePath(".env.local");'
  'console.log("env_protected:", p1 && p2 ? "OK" : "FAIL");'
  'console.log("envlocal_protected:", p2 ? "OK" : "FAIL");'
)
try {
  Set-Content -LiteralPath $tmpFile -Value ($lines -join "`n") -Encoding UTF8
  $result = Invoke-TsxWithTimeout -Arguments @($tmpFile) -TimeoutSec 60
  $out = $result.Output
  $ok1 = $out -match 'env_protected:\s*OK'
  $ok2 = $out -match 'envlocal_protected:\s*OK'
  Write-Result "isProtectedFilePath('.env') and ('.env.local') both block" $(if ($ok1) { 'OK' } else { 'FAIL' })
} catch {
  Write-Result "isProtectedFilePath('.env') and ('.env.local') both block" "FAIL"
  Write-Host "  ERROR: $_" -ForegroundColor Red
} finally {
  if (Test-Path -LiteralPath $tmpFile) { Remove-Item -LiteralPath $tmpFile -Force }
}

# 5. Guard library refuses modifications
Write-Host "`n--- Guard library ---" -ForegroundColor Yellow
Write-Result "Block-ProtectedEnvWrite refuses .env" $(if (-not (Block-ProtectedEnvWrite $envFile)) { 'OK' } else { 'FAIL' })
Write-Result "Block-ProtectedEnvWrite refuses .env.local" $(if (-not (Block-ProtectedEnvWrite $envLocal)) { 'OK' } else { 'FAIL' })
Write-Result "Test-ProtectedEnvFilePath matches .env / .env.local" $(if ((Test-ProtectedEnvFilePath $envFile) -and (Test-ProtectedEnvFilePath $envLocal)) { 'OK' } else { 'FAIL' })

# 6. No script may delete or overwrite env files (source invariant)
Write-Host "`n--- No destructive refs to .env ---" -ForegroundColor Yellow
$dangerPatterns = @(
  'Remove-Item[^\r\n]*\.env',
  'Clear-Content[^\r\n]*\.env',
  'Set-Content[^\r\n]*\.env',
  'Out-File[^\r\n]*\.env',
  'rmSync\s*\(\s*["''][^"'']*\.env',
  'unlinkSync\s*\(\s*["''][^"'']*\.env',
  'del\s+["''/][^"'']*\.env',
  'rm\s+["''-][^"'']*\.env',
  'Copy-Item[^\r\n]*-Destination[^\r\n]*\.env'
)
$violations = @()
# The smoke script itself carries these literals (definitions, not calls), so it
# and the guard library (which only ever READS/refuses) are excluded from the scan.
$scanRoot = (Get-Item -Path $PSScriptRoot).FullName
$selfExclude = @(
  (Get-Item -Path $PSCommandPath).FullName,
  (Join-Path $scanRoot "lib\protect-env.ps1")
)
$scanFiles = Get-ChildItem -Path (Join-Path $root "scripts") -Recurse -Include *.ps1,*.ts,*.mjs,*.cjs -File -ErrorAction SilentlyContinue | Where-Object { $selfExclude -notcontains $_.FullName }
$scanFiles += Get-ChildItem -Path (Join-Path $root "src") -Recurse -Include *.ts,*.mjs,*.cjs -File -ErrorAction SilentlyContinue
foreach ($f in $scanFiles) {
  foreach ($lineNum in 1..([System.IO.File]::ReadAllLines($f.FullName).Length)) {
    $line = [System.IO.File]::ReadAllLines($f.FullName)[$lineNum - 1]
    foreach ($pat in $dangerPatterns) {
      if ($line -match $pat) {
        $violations += "$($f.FullName):$lineNum : $($line.Trim())"
      }
    }
  }
}
if ($violations.Count -eq 0) {
  Write-Result "No script in scripts/ or src/ deletes/overwrites .env or .env.local" "OK"
} else {
  foreach ($v in $violations) { Write-Host "  [INFO] potential: $v" -ForegroundColor Yellow }
  Write-Result "No script in scripts/ or src/ deletes/overwrites .env or .env.local" "FAIL"
}

# 7. package.json provides the smoke
Write-Host "`n--- Package wiring ---" -ForegroundColor Yellow
$pkg = Get-Content -LiteralPath (Join-Path $root "package.json") -Raw | ConvertFrom-Json
Write-Result "smoke:env-protection in package.json" $(if ($pkg.scripts.'smoke:env-protection') { 'OK' } else { 'FAIL' })

Write-Host "`n=== smoke:env-protection $(if ($script:exitCode -eq 0) { 'PASSED' } else { 'FAILED' }) ===" -ForegroundColor $(if ($script:exitCode -eq 0) { 'Green' } else { 'Red' })
exit $script:exitCode