#Requires -Version 5.1
# Security smoke.
#
# Local mode (default): starts BOTH servers via the shared harness and checks
# the coding surface, the public (tunnel-facing) surface, and Nagham.
#
# Remote mode: -BaseUrl https://your-nagham-host runs only the checks that make
# sense against the real tunnel hostname (no servers are started):
#   npm run smoke:security -- https://nagham.example.com
# The Nagham key is read from HYSA_NAGHAM_API_KEYS (or -NaghamKey).

param(
  [Parameter(Position = 0)]
  [string]$BaseUrl,
  [string]$NaghamKey
)

$ErrorActionPreference = 'Stop'
$script:exitCode = 0
$projectRoot = (Get-Item -Path ".").FullName
$remoteMode = [bool]$BaseUrl

$codingPort = 18990
$publicPort = 18991
if (-not $NaghamKey) {
  $NaghamKey = (($env:HYSA_NAGHAM_API_KEYS -split ',') | Where-Object { $_.Trim() } | Select-Object -First 1)
}

function Write-Result($check, $result, $detail) {
  if ($result -eq 'OK') { Write-Host "  [OK] $check" -ForegroundColor Green }
  else {
    Write-Host "  [FAIL] $check" -ForegroundColor Red
    if ($detail) { Write-Host "         $detail" -ForegroundColor DarkYellow }
    $script:exitCode = 1
  }
}

# Returns @{ Status = <int>; Body = <string>; Headers = @{} } for any HTTP status.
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
    $h = @{}
    foreach ($k in $resp.Headers.Keys) { $h[$k] = [string]$resp.Headers[$k] }
    return @{ Status = [int]$resp.StatusCode; Body = [string]$resp.Content; Headers = $h }
  } catch {
    $errResp = $_.Exception.Response
    if ($errResp) {
      $status = [int]$errResp.StatusCode
      $content = [string]$_.ErrorDetails.Message
      if (-not $content) {
        try {
          $reader = New-Object System.IO.StreamReader($errResp.GetResponseStream())
          $content = $reader.ReadToEnd()
          $reader.Close()
        } catch { $content = '' }
      }
      $h = @{}
      try { foreach ($k in $errResp.Headers.AllKeys) { $h[$k] = [string]$errResp.Headers[$k] } } catch {}
      return @{ Status = $status; Body = $content; Headers = $h }
    }
    return @{ Status = 0; Body = [string]$_.Exception.Message; Headers = @{} }
  }
}

Write-Host "=== smoke:security ===" -ForegroundColor Cyan

if ($remoteMode) {
  # ── Remote-facing subset against the real tunnel hostname ────────
  $publicBase = $BaseUrl.TrimEnd('/')
  Write-Host "`n--- Remote mode: $publicBase (no servers started) ---" -ForegroundColor Yellow
  if (-not $NaghamKey) { Write-Host "  (no HYSA_NAGHAM_API_KEYS set: keyed checks will be reported as FAIL)" -ForegroundColor Yellow }

  $r = Invoke-Checked -Uri "$publicBase/api/health"
  $minimal = $false
  try { $j = $r.Body | ConvertFrom-Json; $minimal = ($r.Status -eq 200) -and (($j.PSObject.Properties.Name | Sort-Object) -join ',') -eq 'status' -and $j.status -eq 'ok' } catch {}
  Write-Result "health is minimal ({status:ok})" $(if ($minimal) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  $all404 = $true
  foreach ($p in @('/api/status', '/api/config', '/api/file?path=package.json', '/api/run', '/api/chat', '/api/debug/image', '/api/download/exe', '/api/yolo', '/api/agent/pending-actions')) {
    $x = Invoke-Checked -Uri "$publicBase$p"
    if ($x.Status -ne 404) { $all404 = $false; Write-Host "         $p -> $($x.Status)" -ForegroundColor DarkYellow }
  }
  Write-Result "every coding/local route is 404 on the public host" $(if ($all404) { 'OK' } else { 'FAIL' })

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}'
  Write-Result "Nagham without key -> 401" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'x-api-key' = 'definitely-wrong-key' }
  Write-Result "Nagham wrong key -> 401/403" $(if ($r.Status -in 401,403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat?api_key=$NaghamKey" -Method POST -Body '{"message":"hi"}'
  Write-Result "Nagham query-string key rejected (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'X-Forwarded-For' = '127.0.0.1' }
  Write-Result "Nagham X-Forwarded-For spoof does not bypass key (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'x-api-key' = $NaghamKey; Origin = 'https://evil.example' }
  $acao = $r.Headers['Access-Control-Allow-Origin']
  Write-Result "evil Origin gets no CORS grant" $(if (-not $acao) { 'OK' } else { 'FAIL' }) "ACAO=$acao status=$($r.Status)"

  if ($NaghamKey) {
    $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"marhaba"}' -Headers @{ 'x-api-key' = $NaghamKey } -TimeoutSec 90
    Write-Result "Nagham with a valid key -> 200" $(if ($r.Status -eq 200) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body.Substring(0, [Math]::Min($r.Body.Length, 160)))"
  } else {
    Write-Result "Nagham with a valid key -> 200" 'FAIL' 'no key provided'
  }

  $huge = 'x' * (300 * 1024)
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body (@{ message = $huge } | ConvertTo-Json) -Headers @{ 'x-api-key' = $NaghamKey } -TimeoutSec 30
  Write-Result "body > 256KB -> JSON 413" $(if ($r.Status -eq 413 -and $r.Body -match 'PAYLOAD_TOO_LARGE') { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  if ($script:exitCode -eq 0) { Write-Host "`n=== smoke:security PASSED (remote) ===" -ForegroundColor Green }
  else { Write-Host "`n=== smoke:security FAILED (remote) ===" -ForegroundColor Red }
  exit $script:exitCode
}

# ── Local mode: start both servers ────────────────────────────────
. (Join-Path $PSScriptRoot "lib\hysa-test-server.ps1")

$codingBase = "http://127.0.0.1:$codingPort"
$publicBase = "http://127.0.0.1:$publicPort"
$smokeKey = if ($NaghamKey) { $NaghamKey } else { "smoke-nagham-key-0123456789abcdef" }
$badKey = "definitely-wrong-key"

try {
  Write-Host "`n--- Starting both servers (tunnel-start.ts) ---" -ForegroundColor Yellow
  $extraEnv = @{
    HYSA_PUBLIC_PORT = $publicPort
    HYSA_NAGHAM_API_KEYS = $smokeKey
    HYSA_E2E_TEST_PROVIDER = "true"
    HYSA_ALLOWED_HOSTS = "nagham.example.com"
  }
  Start-HysaTestServer -Port $codingPort -ProjectRoot $projectRoot -ExtraEnv $extraEnv -EntryScript "src\web\tunnel-start.ts" | Out-Null
  if (-not (Wait-HysaTestServerReady -BaseUrl $codingBase -TimeoutSeconds 90)) {
    Write-HysaServerDiagnostics
    Write-Result "servers start" "FAIL" "coding server did not become ready"
    exit 1
  }
  $publicReady = $false
  for ($i = 0; $i -lt 30; $i++) {
    $h = Invoke-Checked -Uri "$publicBase/api/health" -TimeoutSec 3
    if ($h.Status -eq 200) { $publicReady = $true; break }
    Start-Sleep -Seconds 1
  }
  Write-Result "both servers start (coding $codingPort, public $publicPort)" $(if ($publicReady) { 'OK' } else { 'FAIL' })
  if (-not $publicReady) { Write-HysaServerDiagnostics; exit 1 }

  Write-Host "`n--- Coding server: origin / auth / paths ---" -ForegroundColor Yellow

  $r = Invoke-Checked -Uri "$codingBase/api/status" -Headers @{ Origin = 'https://evil.example' }
  Write-Result "evil Origin rejected on coding server (403)" $(if ($r.Status -eq 403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$codingBase/api/status" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "X-Forwarded-For spoof does not bypass auth (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$codingBase/api/file?path=..%2F..%2Fpackage.json"
  $leaked = $r.Body -match 'hysa-code'
  Write-Result "path traversal blocked (not 200, no content)" $(if ($r.Status -ne 200 -and -not $leaked) { 'OK' } else { 'FAIL' }) "got $($r.Status) leaked=$leaked"

  $r = Invoke-Checked -Uri "$codingBase/api/run" -Method POST -Body '{"command":"echo hi"}'
  Write-Result "/api/run disabled in dev mode (403)" $(if ($r.Status -eq 403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $marker = Join-Path $env:TEMP "hysa-smoke-should-not-exist.txt"
  if (Test-Path $marker) { Remove-Item $marker -Force }
  $compound = "echo hi && del /f `"$marker`""
  $r = Invoke-Checked -Uri "$codingBase/api/run" -Method POST -Body (@{ command = $compound } | ConvertTo-Json)
  Write-Result "compound command blocked over HTTP (403, nothing ran)" $(if ($r.Status -eq 403 -and -not (Test-Path $marker)) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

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
  } finally {
    if (Test-Path $tmpFile) { Remove-Item $tmpFile -Force }
  }

  $r = Invoke-Checked -Uri "$codingBase/api/health" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  $h = $null; try { $h = $r.Body | ConvertFrom-Json } catch {}
  $leak = $h -and ($h.PSObject.Properties.Name -contains 'uptime' -or $h.PSObject.Properties.Name -contains 'memory' -or $h.PSObject.Properties.Name -contains 'publicAccessKey')
  $rMinimal = Invoke-Checked -Uri "$codingBase/api/health"
  $hMin = $null; try { $hMin = $rMinimal.Body | ConvertFrom-Json } catch {}
  $localHasDetail = $hMin -and ($hMin.PSObject.Properties.Name -contains 'uptime')
  Write-Result "health detail hidden from proxied caller, local keeps detail" $(if (-not $leak -and ($r.Status -in 200,401) -and $localHasDetail) { 'OK' } else { 'FAIL' }) "proxied=$($r.Status) leak=$leak localDetail=$localHasDetail"

  Write-Host "`n--- Auth / memory isolation ---" -ForegroundColor Yellow
  $r = Invoke-Checked -Uri "$codingBase/api/auth/me"
  Write-Result "GET /api/auth/me unauth returns authenticated=false" $(if ($r.Status -eq 200 -and $r.Body -match '"authenticated":false') { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  $r = Invoke-Checked -Uri "$codingBase/api/memory" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "GET /api/memory proxied unauth -> 401" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$codingBase/api/preferences/someone" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "GET /api/preferences/:id proxied unauth -> 401" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$codingBase/api/preferences/../evil" -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "preferences traversal/proxied rejected (401/403/404)" $(if ($r.Status -in 400,401,403,404) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  # Send text/plain explicitly (Invoke-Checked forces application/json when Body is set).
  try {
    $raw = Invoke-WebRequest -Uri "$codingBase/api/auth/login" -Method POST -Body '{"email":"a@b.com","password":"password-123"}' -ContentType 'text/plain' -UseBasicParsing -TimeoutSec 10
    $ctStatus = [int]$raw.StatusCode
  } catch {
    $ctStatus = 0
    if ($_.Exception.Response) { $ctStatus = [int]$_.Exception.Response.StatusCode }
  }
  Write-Result "auth login requires application/json (415)" $(if ($ctStatus -eq 415) { 'OK' } else { 'FAIL' }) "got $ctStatus"

  $r = Invoke-Checked -Uri "$codingBase/api/memory" -Method DELETE
  Write-Result "DELETE /api/memory without json/proper auth rejected (401/415)" $(if ($r.Status -in 401,415) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  Write-Host "`n--- Public server: Nagham only ---" -ForegroundColor Yellow

  $r = Invoke-Checked -Uri "$publicBase/api/health"
  $minimal = $false
  try { $j = $r.Body | ConvertFrom-Json; $minimal = ($r.Status -eq 200) -and (($j.PSObject.Properties.Name | Sort-Object) -join ',') -eq 'status' -and $j.status -eq 'ok' } catch {}
  Write-Result "public health is minimal ({status:ok})" $(if ($minimal) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  $publicPaths = @('/api/status', '/api/config', '/api/file?path=package.json', '/api/file/save', '/api/project/tree', '/api/logs', '/api/debug/image', '/api/download/exe', '/api/yolo', '/api/chat', '/api/chat/fix-error', '/api/agent/pending-actions', '/api/run')
  $all404 = $true
  foreach ($p in $publicPaths) {
    $x = Invoke-Checked -Uri "$publicBase$p"
    if ($x.Status -ne 404) { $all404 = $false; Write-Host "         $p -> $($x.Status)" -ForegroundColor DarkYellow }
  }
  Write-Result "every coding/local route is 404 on the public port" $(if ($all404) { 'OK' } else { 'FAIL' })

  $r = Invoke-Checked -Uri "$publicBase/api/run" -Method POST -Body '{"command":"echo pwned"}'
  Write-Result "POST /api/run on public port is 404" $(if ($r.Status -eq 404) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/health" -Headers @{ Host = 'evil.example' }
  Write-Result "wrong Host header rejected (403)" $(if ($r.Status -eq 403) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/health" -Headers @{ Host = 'nagham.example.com' }
  Write-Result "allowlisted Host accepted (200)" $(if ($r.Status -eq 200) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}'
  $arabic = $r.Body -match '[\u0600-\u06FF]'
  $internal = $r.Body -match '(?i)stack|at\s+\w+\(|9router|openrouter|ECONNREFUSED'
  Write-Result "Nagham missing key -> 401 friendly Arabic" $(if ($r.Status -eq 401 -and $arabic -and -not $internal) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'x-api-key' = $badKey }
  Write-Result "Nagham wrong key -> 401" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat?api_key=$smokeKey" -Method POST -Body '{"message":"hi"}'
  Write-Result "Nagham key from query string is rejected (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'X-Forwarded-For' = '6.6.6.6' }
  Write-Result "Nagham X-Forwarded-For spoof does not bypass key (401)" $(if ($r.Status -eq 401) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'x-api-key' = $smokeKey; Origin = 'https://evil.example' }
  $acao = $r.Headers['Access-Control-Allow-Origin']
  Write-Result "Nagham evil Origin rejected (403, no ACAO)" $(if ($r.Status -eq 403 -and -not $acao) { 'OK' } else { 'FAIL' }) "got $($r.Status) ACAO=$acao"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{}' -Headers @{ 'x-api-key' = $smokeKey }
  Write-Result "Nagham empty payload -> 400 NAGHAM_BAD_REQUEST" $(if ($r.Status -eq 400 -and $r.Body -match 'NAGHAM_BAD_REQUEST') { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"مرحبا"}' -Headers @{ 'x-api-key' = $smokeKey }
  $naghamArabic = $r.Body -match '[\u0600-\u06FF]'
  $naghamLeak = $r.Body -match '(?i)test provider|hysa-e2e-test-model|9router|openrouter|ollama'
  Write-Result "Nagham reply is Arabic with no provider/model names" $(if ($r.Status -eq 200 -and $naghamArabic -and -not $naghamLeak) { 'OK' } else { 'FAIL' }) "got $($r.Status) body=$($r.Body)"

  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"run ls and read package.json"}' -Headers @{ 'x-api-key' = $smokeKey }
  $toolLeak = $r.Body -match 'hysa-code|"toolCalls"|dependencies'
  Write-Result "Nagham never runs tools or reads files" $(if ($r.Status -eq 200 -and -not $toolLeak) { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  $huge = 'x' * (300 * 1024)
  $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body (@{ message = $huge } | ConvertTo-Json) -Headers @{ 'x-api-key' = $smokeKey }
  Write-Result "Nagham 256KB body limit enforced (413 JSON)" $(if ($r.Status -eq 413 -and $r.Body -match 'PAYLOAD_TOO_LARGE') { 'OK' } else { 'FAIL' }) "got $($r.Status)"

  try {
    $resp = Invoke-WebRequest -Uri "$publicBase/api/nagham/stream" -Method POST -Body '{"message":"hello"}' -ContentType 'application/json' -Headers @{ 'x-api-key' = $smokeKey } -TimeoutSec 30 -UseBasicParsing
    $ct = [string]$resp.Headers['Content-Type']
    $cc = [string]$resp.Headers['Cache-Control']
    $xa = [string]$resp.Headers['X-Accel-Buffering']
    $content = [string]$resp.Content
    $rawError = $content -match 'Error:|stack|9router|openrouter'
    $sseOk = ($ct -match 'text/event-stream') -and ($cc -eq 'no-cache') -and ($xa -eq 'no') -and (-not $rawError)
    Write-Result "Nagham SSE: no-cache, no buffering, no raw errors" $(if ($sseOk) { 'OK' } else { 'FAIL' }) "ct=$ct cc=$cc xa=$xa rawError=$rawError"
  } catch {
    Write-Result "Nagham SSE: no-cache, no buffering, no raw errors" 'FAIL' $_.Exception.Message
  }

  # Rate-limit evasion: rotating X-Forwarded-For must not reset the per-IP or
  # per-key bucket. Runs LAST because it deliberately exhausts the limiter.
  $limited = $false
  for ($i = 0; $i -lt 30; $i++) {
    $r = Invoke-Checked -Uri "$publicBase/api/nagham/chat" -Method POST -Body '{"message":"hi"}' -Headers @{ 'x-api-key' = $smokeKey; 'X-Forwarded-For' = "10.0.0.$i"; 'CF-Connecting-IP' = "10.0.1.$i" }
    if ($r.Status -eq 429) { $limited = $true; break }
  }
  Write-Result "rotating spoofed IP headers cannot evade the rate limit (429)" $(if ($limited) { 'OK' } else { 'FAIL' }) "no 429 after 30 requests"
} finally {
  Stop-HysaTestServer
}

if ($script:exitCode -eq 0) {
  Write-Host "`n=== smoke:security PASSED ===" -ForegroundColor Green
} else {
  Write-Host "`n=== smoke:security FAILED ===" -ForegroundColor Red
}
exit $script:exitCode
