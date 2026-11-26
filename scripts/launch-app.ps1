# Opens Game review in its own Chrome window. It runs the built app
# (scripts/serve.mjs serving dist/), which is much faster than the dev server:
# a dropped piece lands in one or two frames instead of five. The app is
# rebuilt first whenever its code changed since the last build (a few seconds).
# The port is fixed at 5174 because the browser keeps the username, appearance
# settings and cached reviews per origin; a different port would open on an
# empty app.
#
# The Desktop shortcut runs this hidden:
#   powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File scripts\launch-app.ps1

$ErrorActionPreference = 'Stop'
$port = 5174
$url = "http://localhost:$port/"
$root = Split-Path $PSScriptRoot -Parent
# One log per port: a running server keeps its log open, so a shared name would block the next one.
$log = Join-Path $env:TEMP "chess-app-serve-$port.log"
$buildLog = Join-Path $env:TEMP 'chess-app-build.log'

function Show-Error([string]$text) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($text, 'Game review') | Out-Null
}

# 'build' when serve.mjs answers, 'other' for anything else on the port (the dev server), $null for nothing.
function Get-Server {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 $url
    if ($r.Headers['X-Game-Review'] -eq 'build') { 'build' } else { 'other' }
  } catch { $null }
}

function Test-Stale {
  $built = Join-Path $root 'dist\index.html'
  if (-not (Test-Path $built)) { return $true }
  $builtAt = (Get-Item $built).LastWriteTimeUtc
  $sources = @(Get-ChildItem (Join-Path $root 'src'), (Join-Path $root 'public') -Recurse -File) +
    @(Get-Item (Join-Path $root 'index.html'), (Join-Path $root 'vite.config.ts'), (Join-Path $root 'package-lock.json'))
  [bool]($sources | Where-Object { $_.LastWriteTimeUtc -gt $builtAt } | Select-Object -First 1)
}

Push-Location $root
try {
  if (Test-Stale) {
    # Through cmd: in Windows PowerShell, redirecting a native command's stderr
    # turns its warnings into errors, which $ErrorActionPreference would stop on.
    & cmd.exe /c "node scripts\copy-stockfish.mjs > `"$buildLog`" 2>&1 && node node_modules\vite\bin\vite.js build >> `"$buildLog`" 2>&1"
    if ($LASTEXITCODE -ne 0) {
      Show-Error "Game review couldn't be rebuilt after its code changed.`n`nThe build log is at $buildLog"
      exit 1
    }
  }
} finally {
  Pop-Location
}

$server = Get-Server
if ($server -eq 'other') {
  # A dev server is holding the port; stop it so the faster built app takes its place.
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 300
  $server = $null
}
if (-not $server) {
  # Hidden, and left running after the window closes so the next launch is instant.
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "node scripts\serve.mjs $port > `"$log`" 2>&1" -WorkingDirectory $root -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Server) -ne 'build') {
    if ((Get-Date) -gt $deadline) {
      Show-Error "The app's server didn't start within 30 seconds.`n`nIts log is at $log"
      exit 1
    }
    Start-Sleep -Milliseconds 200
  }
}

$chrome = $null
foreach ($key in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe') {
  $p = (Get-ItemProperty $key -ErrorAction SilentlyContinue).'(default)'
  if ($p -and (Test-Path $p)) { $chrome = $p; break }
}

if ($chrome) {
  Start-Process -FilePath $chrome -ArgumentList "--app=$url"
} else {
  # No Chrome: fall back to the default browser.
  Start-Process $url
}
