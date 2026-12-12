# Opens Game review (fast) in its own Chrome window. It runs an optimised
# production build under `vite preview`, rebuilt only when the code has changed
# since the last build, instead of the much slower dev server. The port is
# fixed at 5175 (the original app uses 5174) because the browser
# keeps the username, appearance settings and cached reviews per origin; a
# different port would open on an empty app.
#
# The Desktop shortcut runs this hidden:
#   powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File scripts\launch-app.ps1

$ErrorActionPreference = 'Stop'
$port = 5175
$url = "http://localhost:$port/"
$root = Split-Path $PSScriptRoot -Parent
$log = Join-Path $env:TEMP 'chess-app-fast-server.log'

function Test-Up {
  try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 $url).StatusCode -eq 200 } catch { $false }
}

function Show-Error([string]$text) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($text, 'Game review') | Out-Null
}

# True when dist/ is missing or older than any source the build reads.
function Test-NeedsBuild {
  $built = Join-Path $root 'dist\index.html'
  if (-not (Test-Path $built)) { return $true }
  $at = (Get-Item $built).LastWriteTimeUtc
  $sources = @(Get-ChildItem -Path (Join-Path $root 'src') -Recurse -File) +
    @('index.html', 'vite.config.ts', 'package.json', 'github-plugin.ts' | ForEach-Object { Get-Item (Join-Path $root $_) -ErrorAction SilentlyContinue })
  return [bool]($sources | Where-Object { $_.LastWriteTimeUtc -gt $at } | Select-Object -First 1)
}

if (-not (Test-Up)) {
  if (Test-NeedsBuild) {
    $build = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "npm run build:fast > `"$log`" 2>&1" -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
    if ($build.ExitCode -ne 0) {
      Show-Error "Building the app failed.`n`nIts log is at $log"
      exit 1
    }
  }
  # Hidden, and left running after the window closes so the next launch is instant.
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "npx vite preview --port $port --strictPort >> `"$log`" 2>&1" -WorkingDirectory $root -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(60)
  while (-not (Test-Up)) {
    if ((Get-Date) -gt $deadline) {
      Show-Error "The app's server didn't start within 60 seconds.`n`nIts log is at $log"
      exit 1
    }
    Start-Sleep -Milliseconds 300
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
