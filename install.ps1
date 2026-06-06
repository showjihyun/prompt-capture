#!/usr/bin/env pwsh
# install.ps1 — install the capture-prompt Claude Code skill (Windows).
#
#   irm https://raw.githubusercontent.com/showjihyun/prompt-capture/main/install.ps1 | iex
#
# Installs into %USERPROFILE%\.claude\skills\capture-prompt and wires the optional
# `claude-cap` launcher into %USERPROFILE%\.claude\bin. Re-running updates in place.
$ErrorActionPreference = 'Stop'

$Repo     = 'https://github.com/showjihyun/prompt-capture.git'
$SkillDir = if ($env:CAPTURE_PROMPT_DIR) { $env:CAPTURE_PROMPT_DIR } else { Join-Path $env:USERPROFILE '.claude\skills\capture-prompt' }
$BinDir   = if ($env:CAPTURE_PROMPT_BIN) { $env:CAPTURE_PROMPT_BIN } else { Join-Path $env:USERPROFILE '.claude\bin' }

$Files = @('SKILL.md','capture.mjs','serve.mjs','view.mjs','selfcheck.mjs',
           'claude-cap.sh','claude-cap.ps1','capture-prompt.html',
           'claude-code-cli-capture.md','claude-code-cli-capture-architecture.md',
           'LICENSE','README.md')

function Say  ($m) { Write-Host $m -ForegroundColor Green }
function Warn ($m) { Write-Host $m -ForegroundColor Yellow }

if (-not (Get-Command git -ErrorAction SilentlyContinue))    { Warn 'git not found on PATH — required to install.'; exit 1 }
if (-not (Get-Command node -ErrorAction SilentlyContinue))   { Warn "WARNING: 'node' not on PATH — the skill needs it at runtime." }
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Warn "WARNING: 'claude' CLI not on PATH — the skill needs it at runtime." }

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("pc-" + [System.IO.Path]::GetRandomFileName())
try {
  Say 'Fetching capture-prompt…'
  git clone --depth 1 -q $Repo $tmp

  New-Item -ItemType Directory -Force -Path $SkillDir | Out-Null
  foreach ($f in $Files) {
    $src = Join-Path $tmp $f
    if (Test-Path $src) { Copy-Item -Force $src (Join-Path $SkillDir $f) }
  }
  Say "Installed skill -> $SkillDir"

  # Wire the claude-cap launcher: a .cmd shim that calls the PowerShell launcher.
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  $launcher = Join-Path $SkillDir 'claude-cap.ps1'
  $shim     = Join-Path $BinDir   'claude-cap.cmd'
  "@echo off`r`npwsh -NoProfile -ExecutionPolicy Bypass -File `"$launcher`" %*" |
    Set-Content -Encoding ASCII $shim
  Say "Linked launcher  -> $shim"

  $onPath = ($env:PATH -split ';') -contains $BinDir
  if (-not $onPath) {
    Warn "NOTE: $BinDir is not on PATH. Add it to use 'claude-cap':"
    Warn "      [Environment]::SetEnvironmentVariable('Path', `"$BinDir;`$env:PATH`", 'User')"
  }

  Write-Host ''
  Write-Host 'Done. Inside Claude Code, run:  /capture-prompt'
  Write-Host "Or from a shell:                node `"$SkillDir\capture.mjs`" `"your prompt`""
  Write-Host "Verify the pipeline (no cost):  node `"$SkillDir\selfcheck.mjs`""
}
finally {
  if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
}
