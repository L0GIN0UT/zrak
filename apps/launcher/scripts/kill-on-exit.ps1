<#
Proves "the ffmpeg child dies with the app": starts the app in --spawn-and-hang mode (it launches a
long ffmpeg and writes both PIDs to a temp file), kills the app process hard with Stop-Process (no
cleanup code can run, like a crash) and checks that the ffmpeg PID is gone within 2 s.
Exit code 0 = pass.
#>
param([string]$Exe, [double]$LimitSeconds = 2.0)
. "$PSScriptRoot\common.ps1"
$Exe = Resolve-LauncherExe -Exe $Exe
$out = New-TempFile 'asci-hang'
$app = Start-Process -FilePath $Exe -ArgumentList '--spawn-and-hang', "`"$out`"" -PassThru
$report = $null
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while ([DateTime]::UtcNow -lt $deadline -and -not $report) {
    Start-Sleep -Milliseconds 100
    $report = Read-JsonFile $out
  }
  if (-not $report -or -not $report.ok) { throw "app did not report an ffmpeg PID: $($report | ConvertTo-Json -Compress)" }
  $ffPid = [int]$report.ffmpegPid
  $ff = Get-Process -Id $ffPid -ErrorAction SilentlyContinue
  if (-not $ff -or $ff.ProcessName -ne 'ffmpeg') { throw "PID $ffPid is not a running ffmpeg" }
  Start-Sleep -Milliseconds 700   # let the encode really run
  if (-not (Get-Process -Id $ffPid -ErrorAction SilentlyContinue)) { throw 'ffmpeg ended by itself before the kill' }

  Stop-Process -Id $app.Id -Force
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt 10 -and (Get-Process -Id $ffPid -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 10 }
  $gone = -not (Get-Process -Id $ffPid -ErrorAction SilentlyContinue)
  $pass = $gone -and $sw.Elapsed.TotalSeconds -le $LimitSeconds
  [pscustomobject]@{
    appPid = $app.Id; ffmpegPid = $ffPid; ffmpegGone = $gone
    secondsToGone = [math]::Round($sw.Elapsed.TotalSeconds, 3); limitSeconds = $LimitSeconds; pass = $pass
  } | ConvertTo-Json -Compress
  if (-not $pass) { exit 1 }
} finally {
  Stop-Tree $app.Id
  Remove-Item -Path $out -ErrorAction SilentlyContinue
}
