#!/usr/bin/env pwsh
# claude-cap - launch `claude` with request capture turned ON for this session.
# Safe by design: it auto-starts the capture proxy only when needed and only
# this launched session is routed through it - your plain `claude` is untouched,
# so a stopped proxy can never break normal usage.
#
#   claude-cap [claude args...]   # start a captured session (proxy auto-starts)
#   claude-cap status             # is the proxy running? where does it log?
#   claude-cap stop               # stop the proxy (flushes cleanly)
#
# Captures append to ./api-capture/ in the current directory. Port via
# $env:CAPTURE_PORT (default 8788).
#
# No param() block on purpose: it lets flags like `-p` pass straight to claude.

$Port = if ($env:CAPTURE_PORT) { [int]$env:CAPTURE_PORT } else { 8788 }
$Skill = Join-Path $env:USERPROFILE ".claude\skills\capture-prompt"
$Marker = Join-Path $Skill ".run-$Port.dir"

function Get-Proxy { Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue }
function Get-ProxyDir { if (Test-Path $Marker) { (Get-Content $Marker -Raw).Trim() } else { "" } }

$sub = if ($args.Count -ge 1) { "$($args[0])" } else { "" }

switch ($sub) {
  'stop' {
    if (-not (Get-Proxy)) { "no capture proxy running on $Port"; return }
    try {
      Invoke-WebRequest -UseBasicParsing -Method POST -TimeoutSec 4 `
        -Uri "http://127.0.0.1:$Port/__capture_control/stop" | Out-Null
      "capture proxy stopped (flushed) on $Port"
    }
    catch {
      $c = Get-Proxy
      if ($c) { Stop-Process -Id $c.OwningProcess -Force; "capture proxy stopped (forced) on $Port" }
    }
    return
  }
  'status' {
    if (Get-Proxy) { "ON  - capture proxy on 127.0.0.1:$Port -> $(Get-ProxyDir)" }
    else { "OFF - no capture proxy on $Port" }
    return
  }
  default {
    $here = Join-Path (Get-Location).Path "api-capture"
    if (-not (Get-Proxy)) {
      Start-Process node -ArgumentList @("`"$Skill\serve.mjs`"", "--port", "$Port") `
        -WorkingDirectory (Get-Location) -WindowStyle Hidden
      Start-Sleep -Milliseconds 900
      if (-not (Get-Proxy)) { Write-Error "Failed to start capture proxy on $Port"; return }
      Write-Host "capture ON (proxy started on $Port) -> $here" -ForegroundColor Green
    }
    else {
      $dir = Get-ProxyDir
      if ($dir -and $dir -ne $here) {
        Write-Host "capture ON (reusing proxy on $Port)" -ForegroundColor Yellow
        Write-Host "  WARNING: this proxy logs to $dir" -ForegroundColor Yellow
        Write-Host "  NOT the current directory. Run 'claude-cap stop' first to log here." -ForegroundColor Yellow
      }
      else {
        Write-Host "capture ON (reusing proxy on $Port) -> $here" -ForegroundColor Green
      }
    }
    $env:ANTHROPIC_BASE_URL = "http://127.0.0.1:$Port"
    try { & claude @args }
    finally { Remove-Item Env:\ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue }
  }
}
