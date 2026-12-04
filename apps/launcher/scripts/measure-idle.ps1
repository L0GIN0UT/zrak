<#
Idle measurements of the release build (roadmap Phase 0, criterion 7). Needs a build with the
`spike` cargo feature (--stats-file): pnpm build:app:spike. -Modes picks which of the three to run.

For each mode the app is started, left to settle, then sampled once a second for -SampleSeconds:
  window     normal window
  minimized  the same window after ShowWindow(SW_MINIMIZE): does rendering stop?
  wallpaper  attached behind the desktop icons (--wallpaper)
Per sample, over the whole process tree (the Tauri exe plus its WebView2 child processes):
  working set and private bytes (sums; shared pages are counted once per process, so the working
  set overstates real memory), CPU % (of one core and of all cores), GPU engine utilisation of those
  PIDs from \GPU Engine(pid_*)\Utilization Percentage (3D engine and all engines), and the FPS the
  app reports about itself (--stats-file). Only aggregate numbers are written; JSON goes to %TEMP%.
#>
param(
  [string]$Exe,
  [int]$SampleSeconds = 30,
  [int]$MinimizedSeconds = 15,
  [int]$SettleSeconds = 8,
  [string]$OutJson,
  [string[]]$Modes = @('window', 'minimized', 'wallpaper')
)
. "$PSScriptRoot\common.ps1"
$Exe = Resolve-LauncherExe -Exe $Exe
if (-not $OutJson) { $OutJson = New-TempFile 'asci-measure' }
$Modes = @($Modes | ForEach-Object { $_ -split ',' })   # -File passes 'a,b' as one string
$cores = [Environment]::ProcessorCount

Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Win { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd); }
'@

function Get-GpuByPid {
  # Returns @{ 'pid' -> @{ '3D' = x; 'all' = y } } and the set of adapter LUIDs seen.
  param($Pids)
  $set = [System.Collections.Generic.HashSet[int]]::new([int[]]$Pids)
  $res = @{}; $luids = @{}
  # One path per PID: enumerating every GPU engine of every process takes ~14 s on this machine.
  $paths = @($Pids | ForEach-Object { "\GPU Engine(pid_${_}_*)\Utilization Percentage" })
  $c = Get-Counter -Counter $paths -ErrorAction SilentlyContinue
  if ($c) {
    foreach ($s in $c.CounterSamples) {
      if ($s.InstanceName -match '^pid_(\d+)_luid_(0x[0-9a-fA-F]+_0x[0-9a-fA-F]+)_phys_\d+_eng_\d+_engtype_(.+)$') {
        $procId = [int]$Matches[1]
        if (-not $set.Contains($procId)) { continue }
        if (-not $res.ContainsKey($procId)) { $res[$procId] = @{ '3D' = 0.0; 'all' = 0.0 } }
        $res[$procId]['all'] += $s.CookedValue
        if ($Matches[3] -eq '3D') { $res[$procId]['3D'] += $s.CookedValue; $luids[$Matches[2]] = ($luids[$Matches[2]] + $s.CookedValue) }
      }
    }
  }
  return @{ ByPid = $res; Luids = $luids }
}

function Measure-Mode {
  param([string]$Name, [string[]]$AppArgs, [int]$Seconds, [scriptblock]$AfterSettle)
  $stats = New-TempFile 'asci-stats'
  $p = Start-Process -FilePath $Exe -ArgumentList (@($AppArgs) + @('--stats-file', "`"$stats`"")) -PassThru
  try {
    Start-Sleep -Seconds $SettleSeconds
    if ($AfterSettle) { & $AfterSettle $p; Start-Sleep -Seconds 3 }
    $prevCpu = @{}; $rows = @(); $luidSeen = @{}
    $swAll = [Diagnostics.Stopwatch]::StartNew(); $last = 0.0
    for ($i = 0; $i -lt $Seconds; $i++) {
      $ids = Get-ProcessTreeIds $p.Id
      $gpu = Get-GpuByPid $ids            # takes ~1 s: it is also the sampling clock
      foreach ($k in $gpu.Luids.Keys) { $luidSeen[$k] = $luidSeen[$k] + $gpu.Luids[$k] }
      $now = $swAll.Elapsed.TotalSeconds; $dt = $now - $last; $last = $now
      $ws = 0L; $priv = 0L; $cpuDelta = 0.0; $gpu3d = 0.0; $gpuAll = 0.0; $curCpu = @{}
      foreach ($id in $ids) {
        $pr = Get-Process -Id $id -ErrorAction SilentlyContinue
        if (-not $pr) { continue }
        $ws += $pr.WorkingSet64; $priv += $pr.PrivateMemorySize64
        $t = $pr.TotalProcessorTime.TotalSeconds; $curCpu[$id] = $t
        $cpuDelta += $t - $(if ($prevCpu.ContainsKey($id)) { $prevCpu[$id] } else { 0.0 })
        if ($gpu.ByPid.ContainsKey($id)) { $gpu3d += $gpu.ByPid[$id]['3D']; $gpuAll += $gpu.ByPid[$id]['all'] }
      }
      $isFirst = ($i -eq 0)
      $prevCpu = $curCpu
      $st = Read-JsonFile $stats
      $row = [ordered]@{
        wsMB = [math]::Round($ws / 1MB, 1); privMB = [math]::Round($priv / 1MB, 1); procs = @($ids).Count
        cpuOneCore = if ($isFirst -or $dt -le 0) { $null } else { [math]::Round(100 * $cpuDelta / $dt, 2) }
        gpu3d = [math]::Round($gpu3d, 2); gpuAll = [math]::Round($gpuAll, 2)
        fps = if ($st -and $st.page) { [math]::Round([double]$st.page.fps, 1) } else { $null }
        low1 = if ($st -and $st.page) { [math]::Round([double]$st.page.low1, 1) } else { $null }
        visibility = if ($st -and $st.page) { [string]$st.page.visibility } else { $null }
        minimized = if ($st -and $st.window) { [bool]$st.window.minimized } else { $null }
        attached = if ($st -and $st.window) { [bool]$st.window.attached } else { $null }
      }
      $rows += [pscustomobject]$row
    }
    $st = Read-JsonFile $stats
    $valid = $rows | Where-Object { $null -ne $_.cpuOneCore }
    function Avg($xs) { if (-not $xs) { return $null }; [math]::Round(($xs | Measure-Object -Average).Average, 2) }
    $fpsVals = @($rows | Where-Object { $null -ne $_.fps } | ForEach-Object { $_.fps })
    $summary = [ordered]@{
      mode = $Name; samples = $rows.Count
      processes = [int](($rows | Measure-Object procs -Maximum).Maximum)
      workingSetMB = Avg ($rows | ForEach-Object { $_.wsMB })
      privateMB = Avg ($rows | ForEach-Object { $_.privMB })
      cpuOneCorePct = Avg ($valid | ForEach-Object { $_.cpuOneCore })
      cpuOneCoreMaxPct = if ($valid) { [math]::Round(($valid | Measure-Object cpuOneCore -Maximum).Maximum, 2) } else { $null }
      cpuAllCoresPct = Avg ($valid | ForEach-Object { [math]::Round($_.cpuOneCore / $cores, 3) })
      gpu3dPct = Avg ($rows | ForEach-Object { $_.gpu3d })
      gpu3dMaxPct = [math]::Round(($rows | Measure-Object gpu3d -Maximum).Maximum, 2)
      gpuAllEnginesPct = Avg ($rows | ForEach-Object { $_.gpuAll })
      fpsAvg = Avg $fpsVals
      fpsMin = if ($fpsVals) { ($fpsVals | Measure-Object -Minimum).Minimum } else { $null }
      low1Avg = Avg ($rows | Where-Object { $null -ne $_.low1 } | ForEach-Object { $_.low1 })
      visibility = ($rows | Select-Object -Last 1).visibility
      minimized = ($rows | Select-Object -Last 1).minimized
      attached = ($rows | Select-Object -Last 1).attached
      parentChain = if ($st -and $st.window) { @($st.window.parentChain) } else { $null }
      gpuAdapterLuidsSeen = @($luidSeen.Keys)
      coldStartMs = if ($st) { $st.coldStartMs } else { $null }
      gpuRenderer = if ($st -and $st.page) { [string]$st.page.gpu } else { $null }
    }
    return [pscustomobject]@{ summary = [pscustomobject]$summary; samples = $rows }
  } finally {
    Stop-Tree $p.Id
    Remove-Item -Path $stats -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
  }
}

$exeItem = Get-Item $Exe
$distDir = Join-Path $script:RepoRoot 'apps\launcher\dist'
$distBytes = if (Test-Path $distDir) { (Get-ChildItem $distDir -Recurse -File | Measure-Object Length -Sum).Sum } else { $null }

Write-Host "Measuring $Exe ($cores logical cores)..."
$results = @()
if ($Modes -contains 'window') { $results += Measure-Mode -Name 'window' -AppArgs @() -Seconds $SampleSeconds }
if ($Modes -contains 'minimized') { $results += Measure-Mode -Name 'minimized' -AppArgs @() -Seconds $MinimizedSeconds -AfterSettle {
  param($p)
  $p.Refresh()
  [void][Win]::ShowWindow($p.MainWindowHandle, 6)   # SW_MINIMIZE
} }
if ($Modes -contains 'wallpaper') { $results += Measure-Mode -Name 'wallpaper' -AppArgs @('--wallpaper') -Seconds $SampleSeconds }

$report = [ordered]@{
  exe = $Exe; exeBytes = $exeItem.Length; exeMB = [math]::Round($exeItem.Length / 1MB, 2)
  frontendDistBytes = $distBytes; logicalCores = $cores
  modes = @($results | ForEach-Object { $_.summary })
  samples = @{}
}
foreach ($r in $results) { $report.samples[$r.summary.mode] = $r.samples }
$report | ConvertTo-Json -Depth 8 | Set-Content -Path $OutJson -Encoding utf8

"`nexe: {0} MB ({1} bytes); embedded frontend: {2} KB; cores: {3}" -f $report.exeMB, $report.exeBytes, [math]::Round($distBytes / 1KB), $cores
$report.modes | Select-Object mode, processes, workingSetMB, privateMB, cpuOneCorePct, cpuAllCoresPct, gpu3dPct, gpu3dMaxPct, gpuAllEnginesPct, fpsAvg, fpsMin, visibility, minimized, attached | Format-Table -AutoSize
"cold start to first frame: {0} ms; webview GPU: {1}" -f $report.modes[0].coldStartMs, $report.modes[0].gpuRenderer
"JSON: $OutJson"
