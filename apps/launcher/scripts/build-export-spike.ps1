<#
Builds the export transport spike: a `spike` release exe that also contains the spike page
(ASCI_SPIKE=1 adds export-spike.html to the Vite build) and may fetch from the spike's custom
protocol and the loopback HTTP candidate (the CSP gets two extra connect-src hosts through
TAURI_CONFIG, for this build only).
Output goes to its own cargo target dir so that the default exe is never overwritten.
Prints the exe path.
#>
param([string]$TargetDir = (Join-Path $env:LOCALAPPDATA 'asci_render\cargo-target-export-spike'))
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:ASCI_SPIKE = '1'
$env:CARGO_TARGET_DIR = $TargetDir
$env:TAURI_CONFIG = '{"app":{"security":{"csp":{"connect-src":"ipc: http://ipc.localhost http://exportspike.localhost http://127.0.0.1:*"}}}}'
Push-Location $root
try {
  pnpm --filter '@asci/launcher' tauri build --no-bundle --features spike
  if ($LASTEXITCODE -ne 0) { throw "build failed ($LASTEXITCODE)" }
} finally { Pop-Location }
Join-Path $TargetDir 'release\asci-launcher.exe'
