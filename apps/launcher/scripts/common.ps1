# Shared helpers for the launcher scripts (dot-source: . "$PSScriptRoot\common.ps1").
$ErrorActionPreference = 'Stop'

# Repo root = three levels up from apps/launcher/scripts.
$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path

function Resolve-LauncherExe {
  param([string]$Exe, [string]$Profile = 'release')
  if ($Exe) { return (Resolve-Path $Exe).Path }
  # Cargo output lives outside the project: .cargo/config.toml (git-ignored) sets build.target-dir.
  $target = $env:CARGO_TARGET_DIR
  $cfg = Join-Path $script:RepoRoot '.cargo\config.toml'
  if (-not $target -and (Test-Path $cfg)) {
    $m = Select-String -Path $cfg -Pattern '^\s*target-dir\s*=\s*"([^"]+)"' | Select-Object -First 1
    if ($m) { $target = $m.Matches[0].Groups[1].Value }
  }
  if (-not $target) { throw 'Cannot find the cargo target dir; pass -Exe <path to asci-launcher.exe>.' }
  $path = Join-Path $target "$Profile\asci-launcher.exe"
  if (-not (Test-Path $path)) { throw "Not built: $path (run: pnpm build:app)" }
  return $path
}

function New-TempFile {
  param([string]$Prefix, [string]$Ext = 'json')
  return (Join-Path ([IO.Path]::GetTempPath()) ("{0}-{1}.{2}" -f $Prefix, ([guid]::NewGuid().ToString('N').Substring(0, 8)), $Ext))
}

# All descendants of a process (children, grandchildren, ...) plus the root itself.
function Get-ProcessTreeIds {
  param([int]$RootId)
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
  $ids = [System.Collections.Generic.HashSet[int]]::new()
  [void]$ids.Add($RootId)
  do {
    $before = $ids.Count
    foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId)) { [void]$ids.Add([int]$p.ProcessId) } }
  } while ($ids.Count -ne $before)
  return @($ids)
}

function Stop-Tree {
  param([int]$RootId)
  foreach ($id in (Get-ProcessTreeIds $RootId)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
}

function Read-JsonFile {
  param([string]$Path)
  if (-not (Test-Path $Path)) { return $null }
  try { return (Get-Content -Raw -Path $Path | ConvertFrom-Json) } catch { return $null }
}
