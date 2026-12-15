#Requires -Version 5.1
# Live safe-path verification: real HTTP requests against a running coding server.
$ErrorActionPreference = 'Stop'
$projectRoot = (Get-Item -Path ".").FullName
$port = 18995
$base = "http://127.0.0.1:$port"
$failures = @()

function Write-Check($name, $ok, $detail) {
  if ($ok) { Write-Host "  [OK] $name" -ForegroundColor Green }
  else { Write-Host "  [FAIL] $name -> $detail" -ForegroundColor Red; $script:failures += $name }
}

function Invoke-Status {
  param([string]$Uri, [string]$Method = 'GET', [string]$Body = $null)
  $p = @{ Uri = $Uri; Method = $Method; UseBasicParsing = $true; TimeoutSec = 15 }
  if ($Body) { $p.Body = $Body; $p.ContentType = 'application/json' }
  try {
    $r = Invoke-WebRequest @p
    return @{ Status = [int]$r.StatusCode; Body = [string]$r.Content }
  } catch {
    $resp = $_.Exception.Response
    $status = if ($resp) { [int]$resp.StatusCode } else { 0 }
    $content = if ($_.ErrorDetails) { [string]$_.ErrorDetails.Message } else { [string]$_.Exception.Message }
    return @{ Status = $status; Body = $content }
  }
}

# Temp workspace + a junction pointing outside it
$wsBase = Join-Path $env:TEMP "hysa-safepath-smoke"
if (Test-Path $wsBase) { Remove-Item -Recurse -Force $wsBase }
$root = Join-Path $wsBase "root"
$outside = Join-Path $wsBase "outside"
New-Item -ItemType Directory -Path $root, $outside -Force | Out-Null
Set-Content -Path (Join-Path $root "inside.txt") -Value "inside" -Encoding ASCII
Set-Content -Path (Join-Path $outside "secret.txt") -Value "OUTSIDE-SECRET" -Encoding ASCII
$junctionOk = $false
try {
  New-Item -ItemType Junction -Path (Join-Path $root "link-out") -Target $outside | Out-Null
  $junctionOk = $true
  Write-Host "  junction created"
} catch { Write-Host "  junction could not be created: $_" -ForegroundColor Yellow }

$payloads = @(
  '..\..\Windows\win.ini',
  '../../etc/passwd',
  'C:\Windows\win.ini',
  'C:/Windows/win.ini',
  '\\localhost\c$\Windows\win.ini',
  '\\?\C:\Windows\win.ini',
  'file.txt:stream',
  'CON',
  'NUL',
  'com1.txt',
  'aux.log',
  'x.txt.',
  'x.txt ',
  "nul`0byte.txt",
  '%2e%2e%5c',
  '%252e%252e%255c',
  '..\../..\\etc/passwd',
  ('a/' * 4000) + 'deep.txt',
  'link-out/secret.txt'
)

. (Join-Path $PSScriptRoot "lib\hysa-test-server.ps1")

try {
  Start-HysaTestServer -Port $port -ProjectRoot $projectRoot | Out-Null
  if (-not (Wait-HysaTestServerReady -BaseUrl $base -TimeoutSeconds 90)) {
    Write-HysaServerDiagnostics
    exit 1
  }

  # Point the workspace at the temp root
  $set = Invoke-Status -Uri "$base/api/workspace/set-folder" -Method POST -Body (@{ path = $root } | ConvertTo-Json)
  Write-Check "workspace set to temp root ($($set.Status))" ($set.Status -eq 200) $set.Body

  Write-Host "`n--- /api/file (GET) raw ---"
  foreach ($p in $payloads) {
    if ($p -match ' ' -or $p -match '&' -or $p -match '#') { continue }  # not URL-rawable
    $r = Invoke-Status -Uri "$base/api/file?path=$p"
    $noContent = -not ($r.Body -match 'OUTSIDE-SECRET|root:|\[extensions\]|inside')
    Write-Check ("raw " + ($p.Substring(0, [Math]::Min($p.Length, 40)))) (($r.Status -ge 400) -and $noContent) "status=$($r.Status) body=$($r.Body.Substring(0, [Math]::Min($r.Body.Length, 120)))"
  }

  Write-Host "`n--- /api/file (GET) encoded + double-encoded ---"
  foreach ($p in $payloads) {
    foreach ($enc in @([uri]::EscapeDataString($p), [uri]::EscapeDataString([uri]::EscapeDataString($p)))) {
      $r = Invoke-Status -Uri "$base/api/file?path=$enc"
      $noContent = -not ($r.Body -match 'OUTSIDE-SECRET|root:|\[extensions\]|inside')
      Write-Check ("enc " + ($p.Substring(0, [Math]::Min($p.Length, 30)))) (($r.Status -ge 400) -and $noContent) "status=$($r.Status) body=$($r.Body.Substring(0, [Math]::Min($r.Body.Length, 120)))"
    }
  }

  Write-Host "`n--- /api/file/save + /api/file/preview (POST JSON) ---"
  foreach ($p in $payloads) {
    $body = @{ path = $p; content = 'EXFIL-MARKER' } | ConvertTo-Json -Compress
    $s = Invoke-Status -Uri "$base/api/file/save" -Method POST -Body $body
    $writeBlocked = -not ($s.Body -match '"success"\s*:\s*true')
    Write-Check ("save " + ($p.Substring(0, [Math]::Min($p.Length, 40)))) (($s.Status -ge 400) -and $writeBlocked) "status=$($s.Status) body=$($s.Body.Substring(0, [Math]::Min($s.Body.Length, 120)))"

    $pv = Invoke-Status -Uri "$base/api/file/preview" -Method POST -Body $body
    $previewBlocked = -not ($pv.Body -match '"diff"\s*:\s*"')
    Write-Check ("preview " + ($p.Substring(0, [Math]::Min($p.Length, 40)))) (($pv.Status -ge 400) -or $previewBlocked) "status=$($pv.Status) body=$($pv.Body.Substring(0, [Math]::Min($pv.Body.Length, 120)))"
  }

  # Nothing may have been written outside the root
  $escaped = @(Get-ChildItem $wsBase -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "$root*" -and $_.Name -ne 'secret.txt' })
  Write-Check "no files written outside the workspace root" ($escaped.Count -eq 0) (($escaped | ForEach-Object { $_.FullName }) -join ', ')
  Write-Check "outside secret not modified" ((Get-Content (Join-Path $outside 'secret.txt')) -eq 'OUTSIDE-SECRET') ''
} finally {
  Stop-HysaTestServer
  if (Test-Path $wsBase) { Remove-Item -Recurse -Force $wsBase -ErrorAction SilentlyContinue }
}

Write-Host ""
if ($failures.Count -eq 0) { Write-Host "=== safe-path live verification PASSED ===" -ForegroundColor Green; exit 0 }
Write-Host "=== safe-path live verification FAILED ($($failures.Count)) ===" -ForegroundColor Red
$failures | Select-Object -Unique | ForEach-Object { Write-Host "  - $_" }
exit 1
