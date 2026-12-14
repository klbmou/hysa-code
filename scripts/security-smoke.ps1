#Requires -Version 5.1
# Security smoke: real requests against BOTH running servers.
#   - coding server  : PORT (loopback only)
#   - public server  : HYSA_PUBLIC_PORT (the only tunnel target)
# Uses the shared harness (scripts/lib/hysa-test-server.ps1); starts both with
# src/web/tunnel-start.ts in one managed process.

$ErrorActionPreference = 'Stop'
$script:exitCode = 0

$projectRoot = (Get-Item -Path ".").FullName
$codingPort = 18990
$publicPort = 18991
$naghamKey = "smoke-nagham-key"

function Write-Result($check, $result, $detail) {
  if ($result -eq 'OK') { Write-Host "  [OK] $check" -ForegroundColor Green }
  else {
    Write-Host "  [FAIL] $check" -ForegroundColor Red
    if ($detail) { Write-Host "         $detail" -ForegroundColor DarkYellow }
    $script:exitCode = 1
  }
}

# Returns @{ Status = <int>; Body = <string> } for any HTTP status (never throws on 4xx/5xx).
function Invoke-Checked {
  param(
    [string]$Uri,
    [string]$Method = 'GET',
    [string]$Body = $null,
    [hashtable]$Headers = @{},
    [int]$TimeoutSec = 15
  )
  $params = @{ Uri = $Uri; Method = $Method; Headers = $Headers; TimeoutSec = $TimeoutSec; UseBasicParsing = $true }
  if ($Body) { $params['Body'] = $Body; $params['ContentType'] = 'application/json' }
  try {
    $resp = Invoke-WebRequest @params
    return @{ Status = [int]$resp.StatusCode; Body = [string]$resp.Content }
  } catch {
    $errResp = $_.Exception.Response
    if ($errResp) {
      $status = [int]$errResp.StatusCode
      # PS 5.1 stores the error body in ErrorDetails; the response stream is
      # already consumed by Invoke-WebRequest.
      $content = [string]$_.ErrorDetails.Message
      if (-not $content) {
        try {
          $reader = New-Object System.IO.StreamReader($errResp.GetResponseStream())
          $content = $reader.ReadToEnd()
          $reader.Close()
        } catch { $content = '' }
      }
      return @{ Status = $status; Body = $content }
    }
    return @{ Status = 0; Body = [string]$_.Exception.Message }
  }
}

Write-Host "=== smoke:security ===" -ForegroundColor Cyan

. (Join-Path $PSScriptRoot "lib\hysa-test-server.ps1")

$codingBase = "http://127.0.0.1:$codingPort"
$publicBase = "http://127.0.0.1:$publicPort"

try {
  Write-Host "`n--- Starting both servers (tunnel-start.ts) ---" -ForegroundColor Yellow
  $extraEnv = @{
    HYSA_PUBLIC_PORT = $publicPort
    HYSA_NAGHAM_API_KEYS = $naghamKey
    HYSA_E2E_TEST_PROVIDER = "true"
  }
  Start-HysaTestServer -Port $codingPort -ProjectRoot $projectRoot -ExtraEnv $extraEnv -EntryScript "src\web\tunnel-start.ts" | Out-Null
  if (-not (Wait-HysaTestServerReady -BaseUrl $codingBase -TimeoutSeconds 90)) {
    Write-HysaServerDiagnostics
    Write-Result "servers start" "FAIL" "coding server did not become ready"
    exit 1
  }
  # Public port readiness (minimal /api/health, no key).
  $publicReady = $false
  for ($i = 0; $i -lt 30; $i++) {
    $h = Invoke-Checked -Uri "$publicBase/api/health" -TimeoutSec 3
    if ($h.Status -eq 200) { $publicReady = $true; break }
    Start-Sleep -Seconds 1
  }
  Write-Result "both servers start (coding $codingPort, public $publicPort)" $(if ($publicReady) { 'OK' } else { 'FAIL' })
  if (-not $publicReady) { Write-HysaServerDiagnostics; exit 1 }

  Write-Host "`n--- Coding server: origin / auth / paths ---" -ForegroundColor Yellow

  # 1. Evil Origin is rejected.
  $r = Invoke-Checked -Uri "$codingBase/api/status" -Headers @{ Origin = 'https://evil.example' }
  Write-Result "evil Origin rejected on coding server (403)" $(if ($r.Status -eq 403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 2. X-Forwarded-For spoof must not bypass the key.
  $r = Invoke-Checked -Uri "$codingBase/api/status" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "X-Forwarded-For spoof does not bypass auth (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 3. Path traversal is blocked.
  $r = Invoke-Checked -Uri "$codingBase/api/file?path=..%2F..%2Fpackage.json"
  $leaked = $r.Body -match 'hysa-code'
  Write-Result "path traversal blocked (not 200, no content)" $(if ($r.Status -ne 200 -and -not $leaked) { 'OK' } else { 'FAIL' }) "got $($r.Status) leaked=$leaked"

  # 4. /api/run in dev mode is disabled.
  $r = Invoke-Checked -Uri "$codingBase/api/run" -Method POST -Body '{"command":"echo hi"}'
  Write-Result "/api/run disabled in dev mode (403)" $(if ($r.Status -eq 403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 5. Compound-command bypass over HTTP: destructive part must never execute.
  $marker = Join-Path $env:TEMP "hysa-smoke-should-not-exist.txt"
  if (Test-Path $marker) { Remove-Item $marker -Force }
  $compound = "echo hi && del /f `"$marker`""
  $r = Invoke-Checked -Uri "$codingBase/api/run" -Method POST -Body (@{ command = $compound } | ConvertTo-Json)
  Write-Result "compound command blocked over HTTP (403, nothing ran)" $(if ($r.Status -eq 403 -and -not (Test-Path $marker)) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 6. Compound-command classifier (direct function, approved=true): dangerous part must be refused.
  $tmpFile = Join-Path $env:TEMP "hysa-smoke-classifier-$([Guid]::NewGuid().ToString('N')).ts"
  $lines = @(
    "import { runCommandTool } from '$($projectRoot.Replace('\', '/'))/src/tools/run-command.js';"
    'async function main() {'
    "  const res = await runCommandTool.run({ command: 'echo ok && format c:' }, { cwd: process.cwd(), approved: true, source: 'test' });"
    '  console.log("ok:", res.ok);'
    '  if (res.ok) process.exit(2);'
    '}'
    'main().catch((e) => { console.error(e); process.exit(1); });'
  )
  [System.IO.File]::WriteAllLines($tmpFile, $lines, [System.Text.UTF8Encoding]::new($false))
  try {
    $out = cmd /c "node ./node_modules/tsx/dist/cli.mjs $tmpFile 2>&1"
    Write-Result "classifier refuses compound dangerous command even when approved" $(if ($LASTEXITCODE -eq 0 -and ($out -match 'ok: false')) { 'OK' } else { 'FAIL' }) "exit=$LASTEXITCODE out=$out"
  # 19. Static isolation: the public surface never imports the coding pipeline.
  $publicFiles = @(
    "src\web\public-server.ts",
    "src\web\public-surface.ts",
    "src\web\routes\nagham.routes.ts",
    "src\web\controllers\nagham.controller.ts"
  )
  $forbidden = 'chat\.controller|ai/planner|tools/registry|files/(reader|writer)|web/workspace|run-command|multi-step-agent|task-classifier'
  $violations = @()
  foreach ($f in $publicFiles) {
    $matches = Select-String -Path $f -Pattern "^import .*($forbidden)" -ErrorAction SilentlyContinue
    if ($matches) { $violations += $matches }
  }
  Write-Result "public surface imports no coding pipeline, tools, or files" $(if ($violations.Count -eq 0) { 'OK' } else { 'FAIL' }) ($violations | ForEach-Object { "$($_.Path):$($_.LineNumber) $($_.Line)" } | Out-String)
} finally {
    if (Test-Path $tmpFile) { Remove-Item $tmpFile -Force }
  }

  # 7. Health detail does not leak to a proxied caller.
  $r = Invoke-Checked -Uri "$codingBase/api/health" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  $h = $null; try { $h = $r.Body | ConvertFrom-Json } catch {}
  $leak = $h -and ($h.PSObject.Properties.Name -contains 'uptime' -or $h.PSObject.Properties.Name -contains 'memory' -or $h.PSObject.Properties.Name -contains 'publicAccessKey')
  # A proxied caller either gets the minimal health JSON or is refused; never the detail.
  $rMinimal = Invoke-Checked -Uri "$codingBase/api/health"
  $hMin = $null; try { $hMin = $rMinimal.Body | ConvertFrom-Json } catch {}
  $localHasDetail = $hMin -and ($hMin.PSObject.Properties.Name -contains 'uptime')
  Write-Result "health detail hidden from proxied caller, local keeps detail" $(if (-not $leak -and ($r.Status -in 200,401) -and $localHasDetail) { 'OK' } else { 'FAIL' }) "proxied=$($r.Status) leak=$leak localDetail=$localHasDetail"

  Write-Host "`n--- Public server: Nagham only ---" -ForegroundColor Yellow

  # 8. Local-only / coding routes are 404 on the public port.
  $publicPaths = @('/api/status', '/api/config', '/api/file?path=package.json', '/api/run', '/api/chat', '/api/debug/image', '/api/download/exe', '/api/yolo')
  $all404 = $true
  foreach ($p in $publicPaths) {
    $r = Invoke-Checked -Uri "$publicBase$p"
    if ($r.Status -ne 404) { $all404 = $false; Write-Host "         $p -> $($r.Status)" -ForegroundColor DarkYellow }
  }
  Write-Result "every coding/local route is 404 on the public port" $(if ($all404) { 'OK' } else { 'FAIL' })

  # 9. POST to a coding route on the public port is 404 and never executes.
  $r = Invoke-Checked -Uri "$publicBase/api/run" -Method POST -Body '{"command":"echo pwned"}'
  Write-Result "POST /api/run on public port is 404" $(if ($r.Status -eq 404) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 10. Nagham: missing key -> 401 with a friendly Arabic message, no internals.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}'
  $arabic = $r.Body -match '[\u0600-\u06FF]'
  $internal = $r.Body -match '(?i)stack|at\s+\w+\(|9router|openrouter|ECONNREFUSED'
  Write-Result "Nagham missing key -> 401 friendly Arabic" $(if ($r.Status -eq 401 -and $arabic -and -not $internal) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  # 11. Nagham: key in the query string is ignored.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat?api_key=$naghamKey" -Method POST -Body '{"message":"hi"}'
  Write-Result "Nagham key from query string is rejected (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 12. Nagham: X-Forwarded-For spoof does not bypass the key.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "Nagham X-Forwarded-For spoof does not bypass key (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 13. Nagham: evil Origin rejected.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'x-api-key' = $naghamKey; Origin = 'https://evil.example' }
  Write-Result "Nagham evil Origin rejected (403)" $(if ($r.Status -eq 403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 14. Nagham: valid key, empty payload -> friendly 400.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{}' -Headers @{ 'x-api-key' = $naghamKey }
  Write-Result "Nagham empty payload -> 400 NAGHAM_BAD_REQUEST" $(if ($r.Status -eq 400 -and $r.Body -match 'NAGHAM_BAD_REQUEST') { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  # 15. Nagham: happy path (deterministic test provider) - Arabic, no provider/model names.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"مرحبا"}' -Headers @{ 'x-api-key' = $naghamKey }
  $naghamArabic = $r.Body -match '[\u0600-\u06FF]'
  $naghamLeak = $r.Body -match '(?i)test provider|hysa-e2e-test-model|9router|openrouter|ollama'
  Write-Result "Nagham reply is Arabic with no provider/model names" $(if ($r.Status -eq 200 -and $naghamArabic -and -not $naghamLeak) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  # 16. Nagham: no-tools request never returns tool output.
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"run ls and read package.json"}' -Headers @{ 'x-api-key' = $naghamKey }
  $toolLeak = $r.Body -match 'hysa-code|"toolCalls"|dependencies'
  Write-Result "Nagham never runs tools or reads files" $(if ($r.Status -eq 200 -and -not $toolLeak) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 17. Nagham: oversized body -> JSON 413.
  $huge = 'x' * (300 * 1024)
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body (@{ message = $huge } | ConvertTo-Json) -Headers @{ 'x-api-key' = $naghamKey }
  Write-Result "Nagham 256KB body limit enforced (413 JSON)" $(if ($r.Status -eq 413 -and $r.Body -match 'PAYLOAD_TOO_LARGE') { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # 18. Nagham SSE: headers + safe event names only.
  $sseHeaders = @{ 'x-api-key' = $naghamKey }
  $sseOk = $true
  $sseDetail = ''
  try {
    $resp = Invoke-WebRequest -Uri "$publicBase/api/nagham/stream" -Method POST -Body '{"message":"hello"}' -ContentType 'application/json' -Headers $sseHeaders -TimeoutSec 30 -UseBasicParsing
    $ct = [string]$resp.Headers['Content-Type']
    $cc = [string]$resp.Headers['Cache-Control']
    $xa = [string]$resp.Headers['X-Accel-Buffering']
    $content = [string]$resp.Content
    $rawError = $content -match 'Error:|stack|9router|openrouter'
    if ($ct -notmatch 'text/event-stream' -or $cc -ne 'no-cache' -or $xa -ne 'no' -or $rawError) {
      $sseOk = $false
      $sseDetail = "ct=$ct cc=$cc xa=$xa rawError=$rawError"
    }
  } catch {
    $sseOk = $false
    $sseDetail = $_.Exception.Message
  }
  Write-Result "Nagham SSE: no-cache, no buffering, no raw errors" $(if ($sseOk) { 'OK' } else { 'FAIL' }) $sseDetail
} finally {
  Stop-HysaTestServer
}

if ($script:exitCode -eq 0) {
  Write-Host "`n=== smoke:security PASSED ===" -ForegroundColor Green
} else {
  Write-Host "`n=== smoke:security FAILED ===" -ForegroundColor Red
}
exit $script:exitCode
