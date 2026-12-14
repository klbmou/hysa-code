# scripts/lib/protect-env.ps1 - Environment file protection guard
# Dot-source this library from any smoke/cleanup/reset script that risks
# touching project env files.
#   . "$PSScriptRoot\protect-env.ps1"
# Usage:
#   Test-ProtectedEnvFilePath "C:\repo\.env.local"     # -> $true
#   Test-HysaEnvKeyPersisted "C:\repo\.env"           # -> parsed key check
#   Block-ProtectedEnvWrite "C:\repo\.env"            # -> prints and returns $false

Set-StrictMode -Version Latest

function Test-ProtectedEnvFilePath {
  param([Parameter(Mandatory = $true)][string]$Path)
  $name = [System.IO.Path]::GetFileName($Path)
  return $name -match '^\.env(\.local)?$' -or $name -match '^\.env\.[A-Za-z0-9._-]+$'
}

function Test-HysaEnvKeyPersisted {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [string]$KeyName = 'NINEROUTER_API_KEY'
  )
  if (-not (Test-Path -LiteralPath $Path)) { return $false }
  $found = $false
  $ok = $false
  foreach ($line in Get-Content -LiteralPath $Path) {
    $trimmed = $line.Trim()
    if ($trimmed -match "^$([regex]::Escape($KeyName))\s*=(.*)$") {
      $found = $true
      $value = $Matches[1].Trim().Trim('"').Trim("'")
      $ok = $value.Length -ge 20 -and $value -notmatch 'YOUR_|HERE|PLACEHOLDER|<.*>'
    }
  }
  return ($found -and $ok)
}

function Block-ProtectedEnvWrite {
  param([Parameter(Mandatory = $true)][string]$Path)
  if (Test-ProtectedEnvFilePath $Path) {
    Write-Host "  [BLOCKED] Refusing to modify protected env file: $Path" -ForegroundColor Yellow
    return $false
  }
  return $true
}