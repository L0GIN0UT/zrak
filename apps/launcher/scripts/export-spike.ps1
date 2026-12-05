<#
Runs one scenario of the export transport spike against the spike exe (build-export-spike.ps1).
Everything it creates lives in the system temp folder and is deleted at the end. It never captures
the screen, never touches windows other than the spike's own, never plays sound.
  -Transport ipc | http | shm (e2e/backpressure/cancel/exit/kill scenarios)
  -Scenario transport | e2e | e2e-pbo | e2e-rgba | e2e-4k | e2e-vertical | backpressure | cancel | exit | kill
#>
param(
  [Parameter(Mandatory)][string]$Exe,
  [string]$Transport = 'ipc',
  [Parameter(Mandatory)][ValidateSet('transport','e2e','e2e-pbo','e2e-rgba','e2e-4k','e2e-vertical','e2e-split','backpressure','cancel','exit','kill')][string]$Scenario
)
. "$PSScriptRoot\common.ps1"
$tmp = [IO.Path]::GetTempPath()
$work = Join-Path $tmp ("asci-export-spike-run-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null

function New-Clip([string]$Name, [int]$W, [int]$H, [int]$Seconds) {
  $path = Join-Path $tmp $Name
  if (-not (Test-Path $path)) {
    & ffmpeg -v error -y -f lavfi -i "testsrc2=size=${W}x${H}:rate=30" -f lavfi -i "sine=frequency=440:sample_rate=48000" `
      -t $Seconds -c:v libx264 -preset ultrafast -crf 23 -pix_fmt yuv420p -c:a aac -b:a 128k $path
    if ($LASTEXITCODE -ne 0) { throw 'clip generation failed' }
  }
  $path
}

function Get-TreeWorkingSetMB([int]$RootId) {
  $sum = 0
  foreach ($id in (Get-ProcessTreeIds $RootId)) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p) { $sum += $p.WorkingSet64 }
  }
  [math]::Round($sum / 1MB, 1)
}

function Invoke-Spike($Spec, [double]$KillAfterSec = 0, [bool]$SampleMemory = $false, [int]$TimeoutSec = 300) {
  $specPath = Join-Path $tmp ("espike-spec-" + [guid]::NewGuid().ToString('N').Substring(0, 8) + ".json")
  $resultPath = Join-Path $tmp ("espike-result-" + [guid]::NewGuid().ToString('N').Substring(0, 8) + ".json")
  [IO.File]::WriteAllText($specPath, ($Spec | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding $false))  # no BOM: serde_json rejects it
  $errPath = $resultPath + '.err'
  $app = Start-Process -FilePath $Exe -ArgumentList '--export-spike', "`"$resultPath`"", '--export-spike-spec', "`"$specPath`"" -PassThru
  $mem = New-Object System.Collections.Generic.List[object]
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $ffPids = @()
  $killed = $false
  try {
    while (-not $app.HasExited -and $sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
      Start-Sleep -Milliseconds 1000
      if ($SampleMemory) { $mem.Add([pscustomobject]@{ t = [math]::Round($sw.Elapsed.TotalSeconds, 1); mb = (Get-TreeWorkingSetMB $app.Id) }) }
      if ($KillAfterSec -gt 0 -and -not $killed -and $sw.Elapsed.TotalSeconds -ge $KillAfterSec) {
        $ff = Get-CimInstance Win32_Process -Filter "Name='ffmpeg.exe'" | Where-Object { (Get-ProcessTreeIds $app.Id) -contains [int]$_.ProcessId }
        $ffPids = @($ff | ForEach-Object { [int]$_.ProcessId })
        Stop-Process -Id $app.Id -Force
        $killed = $true
        $k = [Diagnostics.Stopwatch]::StartNew()
        while ($k.Elapsed.TotalSeconds -lt 10 -and ($ffPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })) { Start-Sleep -Milliseconds 20 }
        $goneAfter = [math]::Round($k.Elapsed.TotalSeconds, 3)
        $left = @($ffPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
        return [pscustomobject]@{ killed = $true; ffmpegPids = $ffPids; ffmpegLeft = $left; secondsToGone = $goneAfter; memory = $mem }
      }
    }
    if (-not $app.HasExited) { Stop-Tree $app.Id; throw "spike timed out after $TimeoutSec s" }
    $result = Read-JsonFile $resultPath
    $stderr = $null
    [pscustomobject]@{ exitCode = $app.ExitCode; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1); result = $result; stderr = $stderr; memory = $mem }
  } finally {
    if (-not $app.HasExited) { Stop-Tree $app.Id }
    Remove-Item $specPath, $resultPath, $errPath -ErrorAction SilentlyContinue
  }
}

function Test-Output($Path, [int]$Frames, [int]$W, [int]$H) {
  $json = & node (Join-Path $PSScriptRoot 'export-spike-verify.mjs') $Path $Frames 30 $W $H
  $json | ConvertFrom-Json
}

function E2E([string]$ClipName, [int]$CW, [int]$CH, [int]$OutW, [int]$OutH, [string]$Fmt, [string]$Readback, [string]$SrcFmt = 'rgba', [int]$SW = 1280, [int]$SH = 720, [int]$Frames = 300, [string]$Preset = 'veryfast', [bool]$Finish = $false) {
  $clip = New-Clip $ClipName $CW $CH 10
  $spec = @{ mode = 'export'; clip = $clip; transport = $Transport; readback = $Readback; finishBeforeRead = $Finish
    export = @{ outFmt = $Fmt; width = $OutW; height = $OutH; srcFmt = $SrcFmt; srcWidth = $SW; srcHeight = $SH; fps = 30; frames = $Frames; preset = $Preset; crf = 18 } }
  $run = Invoke-Spike $spec
  $out = $run.result.finish.outputPath
  $verify = $null
  if ($out -and (Test-Path $out)) { $verify = Test-Output $out $Frames $OutW $OutH }
  [pscustomobject]@{ run = $run; verify = $verify }
}

try {
  switch ($Scenario) {
    'transport' {
      $clip = New-Clip 'asci-export-spike-clip-1080.mp4' 1920 1080 10
      Invoke-Spike @{ mode = 'transport'; clip = $clip; transportFrames = 20 } | ConvertTo-Json -Depth 12
    }
    'e2e'          { E2E 'asci-export-spike-clip-1080.mp4' 1920 1080 1920 1080 'nv12' 'sync' | ConvertTo-Json -Depth 12 }
    'e2e-split'    { E2E 'asci-export-spike-clip-1080.mp4' 1920 1080 1920 1080 'nv12' 'sync' 'rgba' 1280 720 300 'veryfast' $true | ConvertTo-Json -Depth 12 }
    'e2e-pbo'      { E2E 'asci-export-spike-clip-1080.mp4' 1920 1080 1920 1080 'nv12' 'pbo' | ConvertTo-Json -Depth 12 }
    'e2e-rgba'     { E2E 'asci-export-spike-clip-1080.mp4' 1920 1080 1920 1080 'rgba' 'sync' | ConvertTo-Json -Depth 12 }
    'e2e-vertical' { E2E 'asci-export-spike-clip-1080.mp4' 1920 1080 1080 1920 'nv12' 'pbo' 'rgba' 1280 720 | ConvertTo-Json -Depth 12 }
    'e2e-4k'       { E2E 'asci-export-spike-clip-4k.mp4' 3840 2160 3840 2160 'nv12' 'pbo' | ConvertTo-Json -Depth 12 }
    'backpressure' {
      $clip = New-Clip 'asci-export-spike-clip-60s.mp4' 1920 1080 60
      $spec = @{ mode = 'export'; clip = $clip; transport = $Transport; readback = 'pbo'; cancelAfterMs = 60000
        export = @{ outFmt = 'nv12'; width = 1920; height = 1080; srcFmt = 'rgba'; srcWidth = 1280; srcHeight = 720; fps = 30; frames = 1800; preset = 'veryslow'; crf = 18 } }
      Invoke-Spike $spec 0 $true 180 | ConvertTo-Json -Depth 12
    }
    'cancel' {
      $clip = New-Clip 'asci-export-spike-clip-1080.mp4' 1920 1080 10
      $spec = @{ mode = 'export'; clip = $clip; transport = $Transport; readback = 'pbo'; cancelAfterFrames = 100
        export = @{ outFmt = 'nv12'; width = 1920; height = 1080; srcFmt = 'rgba'; srcWidth = 1280; srcHeight = 720; fps = 30; frames = 300; preset = 'veryfast'; crf = 18 } }
      $run = Invoke-Spike $spec
      $left = @(Get-Process ffmpeg -ErrorAction SilentlyContinue | Where-Object { $_.Id -in @($run.result.started.decoderPid, $run.result.started.encoderPid) })
      [pscustomobject]@{ run = $run; ffmpegStillRunning = $left.Count } | ConvertTo-Json -Depth 12
    }
    'exit' {
      $clip = New-Clip 'asci-export-spike-clip-1080.mp4' 1920 1080 10
      $spec = @{ mode = 'export'; clip = $clip; transport = $Transport; readback = 'pbo'; exitAfterFrames = 100
        export = @{ outFmt = 'nv12'; width = 1920; height = 1080; srcFmt = 'rgba'; srcWidth = 1280; srcHeight = 720; fps = 30; frames = 300; preset = 'veryfast'; crf = 18 } }
      $run = Invoke-Spike $spec
      Start-Sleep -Milliseconds 500
      $r = $run.result
      $left = @(Get-Process ffmpeg -ErrorAction SilentlyContinue | Where-Object { $_.Id -in @($r.started.decoderPid, $r.started.encoderPid) })
      $partial = $r.facts.partial
      [pscustomobject]@{ run = $run; ffmpegStillRunning = $left.Count; partialStillExists = (Test-Path $partial) } | ConvertTo-Json -Depth 12
    }
    'kill' {
      $clip = New-Clip 'asci-export-spike-clip-60s.mp4' 1920 1080 60
      $spec = @{ mode = 'export'; clip = $clip; transport = $Transport; readback = 'pbo'; cancelAfterMs = 120000
        export = @{ outFmt = 'nv12'; width = 1920; height = 1080; srcFmt = 'rgba'; srcWidth = 1280; srcHeight = 720; fps = 30; frames = 1800; preset = 'veryslow'; crf = 18 } }
      $dirsBefore = @(Get-ChildItem $tmp -Directory -Filter 'asci-export-spike-[0-9]*' -ErrorAction SilentlyContinue).FullName
      $run = Invoke-Spike $spec 6 $false 60
      $parts = @(Get-ChildItem $tmp -Recurse -Filter '*.mp4.part' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notin $dirsBefore })
      [pscustomobject]@{ run = $run; partialFilesLeftAfterHardKill = @($parts | ForEach-Object { $_.Name }) } | ConvertTo-Json -Depth 12
      Get-ChildItem $tmp -Recurse -Filter '*.mp4.part' -ErrorAction SilentlyContinue | Remove-Item -ErrorAction SilentlyContinue
    }
  }
} finally {
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  # Output folders of the spike process (named by its PID) are removed here, after verification.
  Get-ChildItem $tmp -Directory -Filter 'asci-export-spike-[0-9]*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}
