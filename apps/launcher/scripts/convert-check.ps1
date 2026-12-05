<#
Unattended end-to-end check of the converter backend against a `spike` exe
(build-convert-check.ps1; `--convert-check` exists only in spike builds). The exe opens a small window
of its own, runs the real backend (probe, preview protocol, shared-memory export loop, ffmpeg x2) over
the scenarios below and writes the results; this script verifies the files with ffprobe / ffmpeg.

Everything it creates lives in the system temp folder and is deleted at the end. It never captures
the screen, never touches windows other than the check's own, never plays sound, never sends input.
Native dialogs cannot be driven unattended: pick-source / pick-output / drop are NOT covered here
(see the report for the manual step).

  -Scenario formats | calibrate | edge | cancel | exit | kill | folder | source | preview | screen | all
#>
param(
  [Parameter(Mandatory)][string]$Exe,
  [ValidateSet('formats', 'calibrate', 'edge', 'cancel', 'exit', 'kill', 'folder', 'source', 'preview', 'screen', 'all')][string]$Scenario = 'all',
  [int]$TimeoutSec = 600,
  [string[]]$Only = @()
)
. "$PSScriptRoot\common.ps1"
$tmp = [IO.Path]::GetTempPath()
$work = Join-Path $tmp ('asci-convert-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
$verify = Join-Path $PSScriptRoot 'convert-check-verify.mjs'
$report = New-Object System.Collections.Generic.List[object]

function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding $false)) }

function New-Clip([string]$Name, [string[]]$Video, [int]$Seconds, [bool]$Audio = $true, [string[]]$Extra = @()) {
  $path = Join-Path $work $Name
  $a = @('-v', 'error', '-y') + $Video
  if ($Audio) { $a += @('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000') }
  $a += @('-t', $Seconds, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p')
  if ($Audio) { $a += @('-c:a', 'aac', '-b:a', '128k') } else { $a += '-an' }
  $a += $Extra + @($path)
  & ffmpeg @a
  if ($LASTEXITCODE -ne 0) { throw "clip generation failed: $Name" }
  $path
}

$script:peakByName = @{}
function Get-TreeStats([int]$RootId) {
  $ws = 0; $priv = 0
  foreach ($id in (Get-ProcessTreeIds $RootId)) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p) {
      $ws += $p.WorkingSet64; $priv += $p.PrivateMemorySize64
      $mb = [math]::Round($p.WorkingSet64 / 1MB)
      $key = "$($p.ProcessName)"
      if (-not $script:peakByName.ContainsKey($key) -or $script:peakByName[$key] -lt $mb) { $script:peakByName[$key] = $mb }
    }
  }
  [pscustomobject]@{ wsMB = [math]::Round($ws / 1MB, 1); privMB = [math]::Round($priv / 1MB, 1) }
}

# Runs the exe on a list of scenarios. -OnNote is called with the parsed result file each time it
# changes while the app runs (to react to a "running" note); -KillAfterNote stops the app hard then.
function Invoke-Check($Scenarios, [scriptblock]$OnNote = $null, [bool]$KillOnNote = $false, [int]$Limit = $TimeoutSec) {
  $id = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $specPath = Join-Path $tmp "convcheck-spec-$id.json"
  $resultPath = Join-Path $tmp "convcheck-result-$id.json"
  $specBody = @{ scenarios = @($Scenarios) }
  if ($script:windowSize) { $specBody.window = $script:windowSize }
  Write-Utf8 $specPath ($specBody | ConvertTo-Json -Depth 8)
  $app = Start-Process -FilePath $Exe -ArgumentList '--convert-check', "`"$resultPath`"", '--convert-check-spec', "`"$specPath`"" -PassThru
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $script:peakByName = @{}
  $lastStats = 0; $peakWs = 0; $peakPriv = 0; $acted = $false; $killed = $false; $ffAtKill = @()
  try {
    while (-not $app.HasExited -and $sw.Elapsed.TotalSeconds -lt $Limit) {
      Start-Sleep -Milliseconds 50
      $r = Read-JsonFile $resultPath
      if ($r -and $r.running -and -not $acted -and $OnNote) {
        $acted = $true
        if ($KillOnNote) {
          # Fast path first: the export may only have a few seconds left.
          $ffAtKill = @(Get-CimInstance Win32_Process -Filter "Name='ffmpeg.exe' AND ParentProcessId=$($app.Id)" | ForEach-Object { [int]$_.ProcessId })
          Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
          $killed = $true
          break
        }
        & $OnNote $r $app
      }
      if ($sw.ElapsedMilliseconds - $lastStats -ge 400) {
        $lastStats = $sw.ElapsedMilliseconds
        $m = Get-TreeStats $app.Id
        $peakWs = [math]::Max($peakWs, $m.wsMB); $peakPriv = [math]::Max($peakPriv, $m.privMB)
      }
    }
    if (-not $app.HasExited -and -not $killed) { Stop-Tree $app.Id; throw "check timed out after $Limit s" }
    if ($killed) {
      $k = [Diagnostics.Stopwatch]::StartNew()
      while ($k.Elapsed.TotalSeconds -lt 10 -and ($ffAtKill | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })) { Start-Sleep -Milliseconds 20 }
      $left = @($ffAtKill | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
      return [pscustomobject]@{ killed = $true; ffmpegAtKill = $ffAtKill.Count; ffmpegLeft = $left.Count; secondsToGone = [math]::Round($k.Elapsed.TotalSeconds, 2); peakWsMB = $peakWs; peakPrivMB = $peakPriv; peakByName = (($script:peakByName.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ' '); result = (Read-JsonFile $resultPath) }
    }
    Start-Sleep -Milliseconds 300
    [pscustomobject]@{ killed = $false; exitCode = $app.ExitCode; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1); peakWsMB = $peakWs; peakPrivMB = $peakPriv; peakByName = (($script:peakByName.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ' '); result = (Read-JsonFile $resultPath) }
  } finally {
    if (-not $app.HasExited) { Stop-Tree $app.Id }
    Remove-Item $specPath, $resultPath -ErrorAction SilentlyContinue
  }
}

function Test-Output($Spec) {
  $p = Join-Path $work ('verify-' + [guid]::NewGuid().ToString('N').Substring(0, 6) + '.json')
  Write-Utf8 $p ($Spec | ConvertTo-Json -Depth 5)
  $json = & node $verify $p
  Remove-Item $p -ErrorAction SilentlyContinue
  if (-not $json) { return [pscustomobject]@{ ok = $false; checks = @{}; facts = @{} } }
  $json | ConvertFrom-Json
}

function Add-Row($Name, $Data) { $report.Add([pscustomobject]($Data + @{ name = $Name })) }

function Failed-Checks($v) {
  if (-not $v) { return 'no verify output' }
  ($v.checks.PSObject.Properties | Where-Object { -not $_.Value } | ForEach-Object { $_.Name }) -join ','
}

function Ffmpeg-Count { @(Get-Process ffmpeg -ErrorAction SilentlyContinue).Count }

function Out-For($Name, $Ext) { Join-Path $work "$Name$Ext" }

# ---------------------------------------------------------------------------------------------
$clip = $null
function Get-Clip1080 { if (-not $script:clip) { $script:clip = New-Clip 'clip1080.mp4' @('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30') 10 }; $script:clip }
# testsrc2 inputs need the audio input as the second -i: New-Clip appends it after the video input.

function Run-Formats {
  $src = Get-Clip1080
  $rows = @(
    @{ id = 'mp4-copy'; format = 'mp4'; ext = '.mp4'; renderer = 'copy'; w = 1920; h = 1080; counter = $true },
    @{ id = 'mp4-copy-nv12'; format = 'mp4'; ext = '.mp4'; renderer = 'copy-nv12'; w = 1920; h = 1080; counter = $true },
    @{ id = 'prores-copy'; format = 'prores4444'; ext = '.mov'; renderer = 'copy'; w = 1920; h = 1080; counter = $true; alpha = $true },
    @{ id = 'png-copy'; format = 'png-sequence'; ext = ''; renderer = 'copy'; w = 1920; h = 1080; counter = $true; alpha = $true },
    @{ id = 'gif-copy'; format = 'gif'; ext = '.gif'; renderer = 'copy'; w = 960; h = 540; counter = $false },
    @{ id = 'mp4-engine'; format = 'mp4'; ext = '.mp4'; renderer = 'engine'; w = 1920; h = 1080; counter = $false },
    @{ id = 'mp4-copy-vert'; format = 'mp4'; ext = '.mp4'; renderer = 'copy'; w = 1080; h = 1920; counter = $true },
    @{ id = 'mp4-engine-vert'; format = 'mp4'; ext = '.mp4'; renderer = 'engine'; w = 1080; h = 1920; counter = $false },
    @{ id = 'prores-engine'; format = 'prores4444'; ext = '.mov'; renderer = 'engine'; w = 1920; h = 1080; counter = $false; alpha = $true },
    @{ id = 'png-engine'; format = 'png-sequence'; ext = ''; renderer = 'engine'; w = 1920; h = 1080; counter = $false; alpha = $true },
    @{ id = 'gif-engine'; format = 'gif'; ext = '.gif'; renderer = 'engine'; w = 960; h = 540; counter = $false }
  )
  if ($Only.Count -gt 0) { $rows = @($rows | Where-Object { $_.id -in $Only }) }
  $scen = foreach ($r in $rows) {
    @{ id = $r.id; kind = 'export'; source = $src; output = (Out-For $r.id $r.ext); format = $r.format; renderer = $r.renderer; width = $r.w; height = $r.h; fps = 30; startSec = 0; endSec = 10; keepAudio = $true }
  }
  $run = Invoke-Check $scen
  foreach ($r in $rows) {
    $res = $run.result.results | Where-Object { $_.id -eq $r.id }
    $out = Out-For $r.id $r.ext
    $v = $null
    if ($res.outcome.kind -eq 'done') {
      $audio = $r.format -in 'mp4', 'prores4444'
      $v = Test-Output @{ path = $out; format = $r.format; frames = 300; fps = 30; width = $r.w; height = $r.h; audio = $audio; counter = $r.counter; alpha = [bool]$r.alpha; alphaMode = $(if ($r.renderer -eq 'engine') { 'ink' } else { 'ramp' }); startSec = 0 }
    }
    Add-Row $r.id @{ scenario = 'formats'; outcome = $res.outcome.kind; message = $res.outcome.message; fps = [math]::Round($res.fps, 1); wallS = [math]::Round($res.wallMs / 1000, 1); renderMsPerFrame = [math]::Round($res.renderMs / [math]::Max(1, $res.framesRendered), 1); bytes = $res.outcome.bytes; ok = ($v -and $v.ok); failed = (Failed-Checks $v); facts = $v.facts; peakWsMB = $run.peakWsMB; peakByName = $run.peakByName; leftovers = @(Get-ChildItem $work -Filter '*.part' -ErrorAction SilentlyContinue).Count }
  }
}

# Sizes and speeds of the real engine's output on two different sources, for estimate.ts.
function Run-Calibrate {
  $busy = Get-Clip1080
  $smooth = New-Clip 'smooth.mp4' @('-f', 'lavfi', '-i', 'mandelbrot=size=1920x1080:rate=30') 5 $true
  $rows = @()
  foreach ($f in @(@{ fmt = 'mp4'; ext = '.mp4' }, @{ fmt = 'prores4444'; ext = '.mov' }, @{ fmt = 'png-sequence'; ext = '' }, @{ fmt = 'gif'; ext = '.gif' })) {
    $sizes = if ($f.fmt -eq 'gif') { @(@(640, 360), @(960, 540), @(480, 854)) } else { @(@(1280, 720), @(1920, 1080), @(1080, 1920), @(3840, 2160)) }
    foreach ($src in @(@{ n = 'smooth'; p = $smooth }, @{ n = 'busy'; p = $busy })) {
      foreach ($sz in $sizes) {
        if ($src.n -eq 'busy' -and $sz[0] -eq 3840) { continue }
        $rows += @{ id = "$($f.fmt)-$($src.n)-$($sz[0])x$($sz[1])"; fmt = $f.fmt; ext = $f.ext; src = $src.p; w = $sz[0]; h = $sz[1]; n = $src.n }
      }
    }
  }
  if ($Only.Count -gt 0) { $rows = @($rows | Where-Object { $_.id -in $Only }) }
  $scen = foreach ($r in $rows) { @{ id = $r.id; kind = 'export'; source = $r.src; output = (Out-For $r.id $r.ext); format = $r.fmt; renderer = 'engine'; width = $r.w; height = $r.h; fps = 30; startSec = 0; endSec = 5; keepAudio = $false } }
  $run = Invoke-Check $scen
  foreach ($r in $rows) {
    $res = $run.result.results | Where-Object { $_.id -eq $r.id }
    Add-Row $r.id @{ scenario = 'calibrate'; format = $r.fmt; source = $r.n; width = $r.w; height = $r.h; frames = $res.framesRendered; outcome = $res.outcome.kind; message = $res.outcome.message; bytes = $res.outcome.bytes; fps = [math]::Round($res.fps, 1); wallS = [math]::Round($res.wallMs / 1000, 2) }
    Remove-Item (Out-For $r.id $r.ext) -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Run-Edge {
  $src = Get-Clip1080
  $vertical = New-Clip 'vertical.mp4' @('-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30') 4
  $noaudio = New-Clip 'noaudio.mp4' @('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30') 4 $false
  # Variable frame rate: drop random frames and keep the timestamps.
  $vfr = New-Clip 'vfr.mp4' @('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=60') 6 $true @('-vf', "select='gt(random(0)\,0.55)'", '-fps_mode', 'vfr')
  # Rotation metadata (a phone clip stored sideways).
  $rot = Join-Path $work 'rotated.mp4'
  & ffmpeg -v error -y -display_rotation 90 -i $noaudio -c copy $rot
  $garbage = Join-Path $work 'garbage.mp4'
  [IO.File]::WriteAllBytes($garbage, (1..5000 | ForEach-Object { Get-Random -Maximum 256 }) -as [byte[]])
  $headOnly = Join-Path $work 'headonly.mp4'
  $bytes = [IO.File]::ReadAllBytes($src); [IO.File]::WriteAllBytes($headOnly, $bytes[0..4000])
  $truncated = Join-Path $work 'truncated.mp4'
  $faststart = Join-Path $work 'fast.mp4'
  & ffmpeg -v error -y -i $src -c copy -movflags +faststart $faststart
  $fb = [IO.File]::ReadAllBytes($faststart); [IO.File]::WriteAllBytes($truncated, $fb[0..([int]($fb.Length / 3))])
  $empty = Join-Path $work 'empty.mp4'; [IO.File]::WriteAllBytes($empty, [byte[]]@())
  $text = Join-Path $work 'notes.txt'; Write-Utf8 $text 'hello'
  $m3u = Join-Path $work 'list.m3u8'; Write-Utf8 $m3u "#EXTM3U`nhttp://127.0.0.1:9/x.ts"
  # Cyrillic name, and a path longer than 260 characters.
  # Built from code points: Windows PowerShell 5.1 reads a script without a BOM as ANSI.
  $cyrOut = Join-Path $work ((-join ([char[]](0x432, 0x44B, 0x445, 0x43E, 0x434, 0x20, 0x44D, 0x442, 0x43E))) + '.mp4')
  $cyr = Join-Path $work ((-join ([char[]](0x43A, 0x43B, 0x438, 0x43F, 0x20, 0x442, 0x435, 0x441, 0x442))) + '.mp4'); Copy-Item $noaudio $cyr
  $deep = $work; while ($deep.Length -lt 290) { $deep = Join-Path $deep ('d' * 40) }
  New-Item -ItemType Directory -Path ('\\?\' + $deep) -Force | Out-Null
  $longName = Join-Path $deep ('s' * 30 + '.mp4')
  Copy-Item $noaudio ('\\?\' + $longName)
  $odd = @{ id = 'odd-size'; kind = 'export'; source = $noaudio; output = (Out-For 'odd' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1001; height = 563; fps = 30; startSec = 0; endSec = 2; keepAudio = $false }
  $scen = @(
    @{ id = 'probe-vertical'; kind = 'probe'; source = $vertical },
    @{ id = 'probe-vfr'; kind = 'probe'; source = $vfr },
    @{ id = 'probe-rotated'; kind = 'probe'; source = $rot },
    @{ id = 'probe-noaudio'; kind = 'probe'; source = $noaudio },
    @{ id = 'probe-garbage'; kind = 'probe'; source = $garbage },
    @{ id = 'probe-headonly'; kind = 'probe'; source = $headOnly },
    @{ id = 'probe-empty'; kind = 'probe'; source = $empty },
    @{ id = 'probe-text'; kind = 'probe'; source = $text },
    @{ id = 'probe-playlist'; kind = 'probe'; source = $m3u },
    @{ id = 'probe-missing'; kind = 'probe'; source = (Join-Path $work 'nope.mp4') },
    @{ id = 'probe-cyrillic'; kind = 'probe'; source = $cyr },
    @{ id = 'probe-longpath'; kind = 'probe'; source = $longName },
    @{ id = 'vertical'; kind = 'export'; source = $vertical; output = (Out-For 'vertical-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1080; height = 1920; fps = 30; startSec = 0; endSec = 4; keepAudio = $true },
    @{ id = 'vfr'; kind = 'export'; source = $vfr; output = (Out-For 'vfr-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 30; startSec = 0; endSec = 5; keepAudio = $true },
    @{ id = 'rotated'; kind = 'export'; source = $rot; output = (Out-For 'rot-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 720; height = 1280; fps = 30; startSec = 0; endSec = 3; keepAudio = $false },
    @{ id = 'noaudio-keep'; kind = 'export'; source = $noaudio; output = (Out-For 'noaudio-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 30; startSec = 0; endSec = 3; keepAudio = $true },
    @{ id = 'range-audio'; kind = 'export'; source = $src; output = (Out-For 'range-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 24; startSec = 3.5; endSec = 8.5; keepAudio = $true },
    @{ id = 'ntsc'; kind = 'export'; source = $src; output = (Out-For 'ntsc-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 29.97; startSec = 0; endSec = 6; keepAudio = $true },
    $odd,
    @{ id = 'corrupt-midstream'; kind = 'export'; source = $truncated; output = (Out-For 'trunc-out' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 30; startSec = 0; endSec = 9; keepAudio = $true },
    @{ id = 'cyrillic-path'; kind = 'export'; source = $cyr; output = $cyrOut; format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 30; startSec = 0; endSec = 2; keepAudio = $false },
    @{ id = 'long-path'; kind = 'export'; source = $longName; output = (Join-Path $deep ('o' * 30 + '.mp4')); format = 'mp4'; renderer = 'copy'; width = 1280; height = 720; fps = 30; startSec = 0; endSec = 2; keepAudio = $false },
    @{ id = 'second-start'; kind = 'second-start'; source = $src; output = (Out-For 'second' '.mp4') },
    @{ id = 'png-percent-name'; kind = 'export'; source = $noaudio; output = (Join-Path $work '100% frames'); format = 'png-sequence'; renderer = 'copy'; width = 640; height = 360; fps = 30; startSec = 0; endSec = 1; keepAudio = $false }
  )
  $run = Invoke-Check $scen
  $res = @{}; foreach ($r in $run.result.results) { $res[$r.id] = $r }
  foreach ($id in $scen | ForEach-Object { $_.id } | Where-Object { $_ -like 'probe-*' }) {
    $r = $res[$id]
    $detail = if ($r.ok) { "$($r.info.kind) $($r.info.width)x$($r.info.height) fps=$([math]::Round($r.info.fps,3)) frames=$($r.info.frames) audio=$($r.info.hasAudio)" } else { "$($r.code): $($r.message)" }
    Add-Row $id @{ scenario = 'edge'; outcome = $(if ($r.ok) { 'accepted' } else { 'rejected' }); detail = $detail }
  }
  $check = @(
    @{ id = 'vertical'; out = (Out-For 'vertical-out' '.mp4'); fmt = 'mp4'; frames = 120; fps = 30; w = 1080; h = 1920; audio = $true; start = 0 },
    @{ id = 'vfr'; out = (Out-For 'vfr-out' '.mp4'); fmt = 'mp4'; frames = 150; fps = 30; w = 1280; h = 720; audio = $true; start = 0 },
    @{ id = 'rotated'; out = (Out-For 'rot-out' '.mp4'); fmt = 'mp4'; frames = 90; fps = 30; w = 720; h = 1280; audio = $false; start = 0 },
    @{ id = 'noaudio-keep'; out = (Out-For 'noaudio-out' '.mp4'); fmt = 'mp4'; frames = 90; fps = 30; w = 1280; h = 720; audio = $false; start = 0 },
    @{ id = 'range-audio'; out = (Out-For 'range-out' '.mp4'); fmt = 'mp4'; frames = 120; fps = 24; w = 1280; h = 720; audio = $true; start = 3.5 },
    @{ id = 'ntsc'; out = (Out-For 'ntsc-out' '.mp4'); fmt = 'mp4'; frames = 180; fps = 29.97; w = 1280; h = 720; audio = $true; start = 0 },
    @{ id = 'odd-size'; out = (Out-For 'odd' '.mp4'); fmt = 'mp4'; frames = 60; fps = 30; w = 1000; h = 562; audio = $false; start = 0 },
    @{ id = 'cyrillic-path'; out = $cyrOut; fmt = 'mp4'; frames = 60; fps = 30; w = 1280; h = 720; audio = $false; start = 0 },
    @{ id = 'long-path'; out = ('\\?\' + (Join-Path $deep ('o' * 30 + '.mp4'))); fmt = 'mp4'; frames = 60; fps = 30; w = 1280; h = 720; audio = $false; start = 0 },
    @{ id = 'png-percent-name'; out = (Join-Path $work '100% frames'); fmt = 'png-sequence'; frames = 30; fps = 30; w = 640; h = 360; audio = $false; start = 0 }
  )
  foreach ($c in $check) {
    $r = $res[$c.id]
    $v = $null
    if ($r.outcome.kind -eq 'done') { $v = Test-Output @{ path = $c.out; format = $c.fmt; frames = $c.frames; fps = $c.fps; width = $c.w; height = $c.h; audio = $c.audio; counter = ($c.fmt -ne 'gif'); alpha = $false; startSec = $c.start } }
    Add-Row $c.id @{ scenario = 'edge'; outcome = $r.outcome.kind; message = $r.outcome.message; code = $r.outcome.code; ok = ($v -and $v.ok); failed = (Failed-Checks $v); facts = $v.facts }
  }
  $mid = $res['corrupt-midstream']
  Add-Row 'corrupt-midstream' @{ scenario = 'edge'; outcome = $mid.outcome.kind; code = $mid.outcome.code; message = $mid.outcome.message; partLeft = @(Get-ChildItem $work -Filter 'trunc-out*' -ErrorAction SilentlyContinue).Count }
  $s2 = $res['second-start']
  Add-Row 'second-start' @{ scenario = 'edge'; outcome = "second=$($s2.secondOutcome.kind)/$($s2.secondOutcome.code) first=$($s2.firstOutcome.kind)"; ffmpegLeft = (Ffmpeg-Count); partLeft = @(Get-ChildItem $work -Filter 'second*' -ErrorAction SilentlyContinue).Count }
  Remove-Item ('\\?\' + $work + '\d' + ('d' * 39)) -Recurse -Force -ErrorAction SilentlyContinue
}

function Run-Cancel {
  $src = Get-Clip1080
  $scen = @(
    @{ id = 'cancel-100'; kind = 'export'; source = $src; output = (Out-For 'cancel100' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $true; cancelAfterFrames = 100 },
    @{ id = 'cancel-1'; kind = 'export'; source = $src; output = (Out-For 'cancel1' '.mp4'); format = 'mp4'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $true; cancelAfterFrames = 1 },
    @{ id = 'cancel-png'; kind = 'export'; source = $src; output = (Out-For 'cancelpng' ''); format = 'png-sequence'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $false; cancelAfterFrames = 60 },
    @{ id = 'cancel-gif'; kind = 'export'; source = $src; output = (Out-For 'cancelgif' '.gif'); format = 'gif'; renderer = 'copy'; width = 960; height = 540; fps = 30; startSec = 0; endSec = 10; keepAudio = $false; cancelAfterFrames = 50 },
    @{ id = 'cancel-prores'; kind = 'export'; source = $src; output = (Out-For 'cancelmov' '.mov'); format = 'prores4444'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $true; cancelAfterFrames = 80 }
  )
  $run = Invoke-Check $scen
  Start-Sleep -Milliseconds 500
  foreach ($s in $scen) {
    $r = $run.result.results | Where-Object { $_.id -eq $s.id }
    Add-Row $s.id @{ scenario = 'cancel'; outcome = $r.outcome.kind; cancelToDoneMs = [math]::Round($r.cancelToDoneMs); framesRendered = $r.framesRendered; partLeft = @(Get-ChildItem $work -Filter "cancel*" -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "*$($s.id.Substring(7))*" }).Count; ffmpegLeft = (Ffmpeg-Count) }
  }
  Add-Row 'cancel-all-files' @{ scenario = 'cancel'; leftoverFiles = @(Get-ChildItem $work -Filter 'cancel*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ',' }
}

function Run-Exit {
  $src = Get-Clip1080
  $out = Out-For 'exitmid' '.mp4'
  $scen = @(@{ id = 'exit-mid'; kind = 'export'; source = $src; output = $out; format = 'mp4'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $true; exitAtFrame = 100 })
  $run = Invoke-Check $scen
  Start-Sleep -Milliseconds 800
  Add-Row 'exit-mid-export' @{ scenario = 'exit'; exitCode = $run.exitCode; ffmpegLeft = (Ffmpeg-Count); partLeft = @(Get-ChildItem $work -Filter 'exitmid*' -ErrorAction SilentlyContinue).Count }
}

function Run-Kill {
  $src = Get-Clip1080
  $out = Out-For 'killed' '.mp4'
  $scen = @(@{ id = 'kill-mid'; kind = 'export'; source = $src; output = $out; format = 'mp4'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $true; noteAtFrame = 100 })
  $run = Invoke-Check $scen { param($r, $app) } $true
  $partAfterKill = @(Get-ChildItem $work -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'killed*' } | ForEach-Object { "$($_.Name) ($($_.Length) B)" })
  # A second launch must sweep the leftover `.part`.
  $second = Invoke-Check @()
  $partAfterRestart = @(Get-ChildItem $work -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'killed*' } | ForEach-Object { "$($_.Name) ($($_.Length) B)" })
  Add-Row 'kill-app-mid-export' @{ scenario = 'kill'; ffmpegAtKill = $run.ffmpegAtKill; ffmpegLeft = $run.ffmpegLeft; secondsToGone = $run.secondsToGone; partAfterKill = ($partAfterKill -join ','); partAfterRestart = ($partAfterRestart -join ',') }
}

function Run-Folder {
  $src = Get-Clip1080
  $out = Out-For 'pngfolder' ''
  $scen = @(@{ id = 'folder-removed'; kind = 'export'; source = $src; output = $out; format = 'png-sequence'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $false; noteAtFrame = 40 })
  $info = @{}
  $run = Invoke-Check $scen {
    param($r, $app)
    $part = "$out.part"
    $t = [Diagnostics.Stopwatch]::StartNew()
    try { Remove-Item $part -Recurse -Force -ErrorAction Stop; $info.removed = $true } catch { $info.removed = $false; $info.error = $_.Exception.Message }
  }
  $r = $run.result.results | Where-Object { $_.id -eq 'folder-removed' }
  Add-Row 'png-folder-removed-mid-export' @{ scenario = 'folder'; folderRemoved = $info.removed; removeError = $info.error; outcome = $r.outcome.kind; code = $r.outcome.code; message = $r.outcome.message; framesRendered = $r.framesRendered; ffmpegLeft = (Ffmpeg-Count) }
}

function Run-Source {
  $src = New-Clip 'victim.mp4' @('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30') 10
  $out = Out-For 'srcdel' '.mp4'
  $scen = @(@{ id = 'source-deleted'; kind = 'export'; source = $src; output = $out; format = 'mp4'; renderer = 'copy'; width = 1920; height = 1080; fps = 30; startSec = 0; endSec = 10; keepAudio = $true; noteAtFrame = 40 })
  $info = @{}
  $run = Invoke-Check $scen {
    param($r, $app)
    try { Remove-Item $src -Force -ErrorAction Stop; $info.deleted = $true } catch { $info.deleted = $false; $info.error = $_.Exception.Message }
  }
  $r = $run.result.results | Where-Object { $_.id -eq 'source-deleted' }
  Add-Row 'source-deleted-mid-export' @{ scenario = 'source'; sourceDeleted = $info.deleted; deleteError = $info.error; outcome = $r.outcome.kind; code = $r.outcome.code; message = $r.outcome.message; ffmpegLeft = (Ffmpeg-Count) }
}

# The REAL converter screen driven by the check command: the source and the output come from the
# command instead of the native dialogs; everything else (preview over asciprev, a click on a palette
# and a target, the Export path, free space, shared memory, ffmpeg) is the screen's own code.
# Photos are compared byte for byte with what the preview showed at the same size.
function Run-Screen {
  $script:windowSize = @{ width = 1280; height = 800 }
  $photo = Join-Path $work 'photo.png'
  & ffmpeg -v error -y -f lavfi -i 'testsrc2=size=1600x900:rate=1' -frames:v 1 $photo
  if ($LASTEXITCODE -ne 0) { throw 'photo generation failed' }
  $clip = New-Clip 'screen-clip.mp4' @('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30') 3
  $rows = @(
    @{ id = 'screen-photo-png'; src = $photo; target = 'still'; palette = 'amber'; fmt = 'png'; ext = '.png'; w = 1600; h = 900; alpha = $false },
    @{ id = 'screen-photo-png-alpha'; src = $photo; target = 'stillAlpha'; palette = 'crimson'; fmt = 'png'; ext = '.png'; w = 1600; h = 900; alpha = $true },
    @{ id = 'screen-photo-jpg'; src = $photo; target = 'stillJpg'; palette = 'mono'; fmt = 'jpg'; ext = '.jpg'; w = 1600; h = 900; alpha = $false },
    @{ id = 'screen-video-mp4'; src = $clip; target = 'reels'; palette = 'amber'; fmt = 'mp4'; ext = '.mp4'; w = 1080; h = 1920; alpha = $false }
  )
  if ($Only.Count -gt 0) { $rows = @($rows | Where-Object { $_.id -in $Only }) }
  $scen = foreach ($r in $rows) { @{ id = $r.id; kind = 'screen'; source = $r.src; output = (Out-For $r.id $r.ext); target = $r.target; palette = $r.palette; seekSec = $(if ($r.fmt -eq 'mp4') { 1 } else { 0 }) } }
  $run = Invoke-Check $scen
  $script:windowSize = $null
  foreach ($r in $rows) {
    $res = $run.result.results | Where-Object { $_.id -eq $r.id }
    $out = Out-For $r.id $r.ext
    $v = $null
    if ($res.endedAs -eq 'done') {
      if ($r.fmt -eq 'mp4') {
        $v = Test-Output @{ path = $out; format = 'mp4'; frames = 90; fps = 30; width = $r.w; height = $r.h; audio = $true; counter = $false; alpha = $false; startSec = 0 }
      } else {
        $v = Test-Output @{ path = $out; format = $r.fmt; frames = 1; fps = 1; width = $r.w; height = $r.h; audio = $false; alpha = $r.alpha; previewDump = $res.previewDump }
      }
    }
    $previewOk = [bool]($res.preview -and $res.preview.ink -gt 0.02 -and $res.preview.colours -gt 8)
    Add-Row $r.id @{ scenario = 'screen'; opened = $res.openedAs; ended = $res.endedAs; error = $res.error; failText = $res.failText; doneText = $res.doneText; previewInk = $res.preview.ink; previewColours = $res.preview.colours; previewShowsAscii = $previewOk; previewStable = ($res.previewStable.equal); exportMs = [math]::Round($res.exportMs); ok = ($v -and $v.ok -and $previewOk); failed = (Failed-Checks $v); facts = $v.facts }
    if ($res.previewDump) { Remove-Item $res.previewDump -ErrorAction SilentlyContinue }
  }
}

function Run-Preview {
  $long = Join-Path $work 'tenmin.mp4'
  if (-not (Test-Path $long)) {
    & ffmpeg -v error -y -f lavfi -i 'testsrc2=size=1280x720:rate=30' -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 600 -c:v libx264 -preset ultrafast -crf 30 -g 60 -pix_fmt yuv420p -c:a aac -b:a 64k -movflags +faststart $long
    if ($LASTEXITCODE -ne 0) { throw 'long clip generation failed' }
  }
  $sizeMB = [math]::Round((Get-Item $long).Length / 1MB, 1)
  $run = Invoke-Check @(@{ id = 'preview-10min'; kind = 'preview'; source = $long; seeks = @(300, 30, 590) })
  $r = $run.result.results | Where-Object { $_.id -eq 'preview-10min' }
  $seeks = ($r.seeks | ForEach-Object { "to $($_.to)s: $([math]::Round($_.ms)) ms at=$([math]::Round($_.at,1)) ready=$($_.ready)" }) -join '; '
  Add-Row 'preview-seek-10min' @{ scenario = 'preview'; fileMB = $sizeMB; peakWsMB = $run.peakWsMB; peakPrivMB = $run.peakPrivMB; duration = $r.duration; metadataMs = [math]::Round($r.metadataMs); seeks = $seeks; webglUpload = $r.webglUpload; afterReleaseStatus = $r.afterRelease; error = $r.error }
}

try {
  switch ($Scenario) {
    'formats' { Run-Formats }
    'calibrate' { Run-Calibrate }
    'edge' { Run-Edge }
    'cancel' { Run-Cancel }
    'exit' { Run-Exit }
    'kill' { Run-Kill }
    'folder' { Run-Folder }
    'source' { Run-Source }
    'preview' { Run-Preview }
    'screen' { Run-Screen }
    'all' { Run-Formats; Run-Edge; Run-Cancel; Run-Exit; Run-Kill; Run-Folder; Run-Source; Run-Preview; Run-Screen }
  }
  $report | ConvertTo-Json -Depth 8
} finally {
  Get-Process ffmpeg -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.StartTime -gt (Get-Date).AddMinutes(-30) } | Out-Null
  Remove-Item ('\\?\' + $work) -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
