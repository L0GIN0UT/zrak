<#
Builds the converter check exe: a `spike` release exe that also contains the check page
(ASCI_SPIKE=1 adds convert-check.html to the Vite build). Output goes to its own cargo target dir so
that neither the default exe nor the export spike exe is overwritten. Prints the exe path.
#>
param([string]$TargetDir = (Join-Path $env:LOCALAPPDATA 'asci_render\cargo-target-convert-check'))
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:ASCI_SPIKE = '1'
$env:CARGO_TARGET_DIR = $TargetDir
Push-Location $root
try {
  pnpm --filter '@asci/launcher' tauri build --no-bundle --features spike
  if ($LASTEXITCODE -ne 0) { throw "build failed ($LASTEXITCODE)" }
} finally { Pop-Location }
Join-Path $TargetDir 'release\asci-launcher.exe'
