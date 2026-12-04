<#
Shows and checks wallpaper mode on the primary monitor:
  1. starts the app with --wallpaper for -Seconds,
  2. prints what the app reports about itself (window class chain, visibility, size, FPS),
  3. optional -ShowDesktop: "show desktop" (Shell.Application.MinimizeAll), reads the report
     again, then restores the windows.
The script never captures the screen: whether the picture really sits behind the desktop
icons is checked by looking at the desktop while it runs. The stats file goes to %TEMP% and
holds aggregate numbers only. WARNING: -ShowDesktop minimises all your windows for about
3 seconds and then restores them.
To just look at it yourself:  asci-launcher.exe --wallpaper --duration 20
#>
param([string]$Exe, [int]$Seconds = 25, [switch]$ShowDesktop)
. "$PSScriptRoot\common.ps1"
$Exe = Resolve-LauncherExe -Exe $Exe

$stats = New-TempFile 'asci-wp-stats'
$p = Start-Process -FilePath $Exe -ArgumentList '--wallpaper', '--duration', $Seconds, '--stats-file', "`"$stats`"" -PassThru
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  do { Start-Sleep -Milliseconds 200; $st = Read-JsonFile $stats } until (($st -and $st.window -and $st.window.attached -and $st.page.frames -gt 30) -or [DateTime]::UtcNow -gt $deadline)
  Start-Sleep -Seconds 1
  $before = Read-JsonFile $stats
  $after = $null
  if ($ShowDesktop) {
    $shell = New-Object -ComObject Shell.Application
    $shell.MinimizeAll()
    try {
      Start-Sleep -Seconds 2
      $after = Read-JsonFile $stats
    } finally { $shell.UndoMinimizeAll() }
  }
  [pscustomobject]@{
    attached = $before.window.attached; parentChain = @($before.window.parentChain); visible = $before.window.visible
    sizedToMonitor = $before.window.sizedToMonitor; fps = $before.page.fps
    afterShowDesktop = if ($after) {
      [pscustomobject]@{ stillAttached = $after.window.attached; visible = $after.window.visible; minimized = $after.window.minimized
        fps = $after.page.fps; visibility = $after.page.visibility }
    } else { $null }
  } | ConvertTo-Json -Depth 5
  Wait-Process -Id $p.Id -Timeout ($Seconds + 10) -ErrorAction SilentlyContinue
} finally {
  Stop-Tree $p.Id
  Remove-Item $stats -ErrorAction SilentlyContinue
}
