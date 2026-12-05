<#
Unattended check of shared programs against a `spike` exe (pnpm build:app:spike). For a built-in
setup, a picture setup and a code setup it writes a player exe into the system temp folder through
the check path (`--make-player`, no dialogs), runs it for a few seconds with `--duration` and checks:
exit code 0, that it took the player branch and ran its scene (the marker file the player writes),
that it drew frames, and that the launcher's settings file was not touched. A damaged copy must
refuse to open (exit code 3) without a window. Everything lives in the temp folder and is deleted.

It never captures the screen, never touches windows other than the player's own (a 960 x 540 window
for six seconds), never plays sound, never sends input.

  powershell -File scripts\check-player.ps1 -Exe <path to the spike asci-launcher.exe>
#>
param(
  [Parameter(Mandatory)][string]$Exe,
  [int]$Seconds = 6
)
. "$PSScriptRoot\common.ps1"
$work = Join-Path ([IO.Path]::GetTempPath()) ('zrak-player-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
$failures = New-Object System.Collections.Generic.List[string]
$rows = New-Object System.Collections.Generic.List[object]
$settings = Join-Path $env:APPDATA 'dev.asci-render.launcher\settings.json'
$settingsBefore = if (Test-Path $settings) { (Get-Item $settings).LastWriteTimeUtc.Ticks } else { 0 }

function Write-Setup([string]$Path, [hashtable]$Header, [byte[]]$Body) {
  $json = [Text.Encoding]::UTF8.GetBytes(($Header | ConvertTo-Json -Compress -Depth 6))
  $ms = New-Object IO.MemoryStream
  $m = [Text.Encoding]::ASCII.GetBytes("ZRAKSET`n")
  $ms.Write($m, 0, $m.Length)
  $len = [BitConverter]::GetBytes([uint32]$json.Length)
  $ms.Write($len, 0, 4)
  $ms.Write($json, 0, $json.Length)
  if ($Body.Length -gt 0) { $ms.Write($Body, 0, $Body.Length) }
  [IO.File]::WriteAllBytes($Path, $ms.ToArray())
}

function Invoke-Timed([string]$File, [string[]]$ArgList, [int]$LimitSec) {
  $p = Start-Process -FilePath $File -ArgumentList $ArgList -PassThru -WindowStyle Normal
  if (-not $p.WaitForExit($LimitSec * 1000)) { Stop-Tree $p.Id; return $null }
  return $p.ExitCode
}

try {
  $png = Join-Path $work 'photo.png'
  & ffmpeg -v error -y -f lavfi -i 'testsrc=size=320x180' -frames:v 1 $png
  if ($LASTEXITCODE -ne 0) { throw 'could not make the sample picture' }
  $scene = @'
({ name: 'check', grid: { cols: 40, rows: 16 }, charset: ' .:-=+*#%@', fontWeight: 600, step: 1 / 60,
   create: () => ({ t: 0 }), update(s, i, dt) { s.t += dt; },
   render(s, surf, fx) { const n = surf.cols * surf.rows; for (let i = 0; i < n; i++) { surf.glyphs[i] = 1 + ((i + Math.floor(s.t * 20)) % (surf.chars.length - 1)); surf.colors[i * 3] = 255; surf.colors[i * 3 + 1] = 60; surf.colors[i * 3 + 2] = 80; } fx.tear = 0; fx.split = 0; fx.scan = 0; } })
'@
  $cases = @(
    @{ name = 'builtin'; kind = 'builtin'; header = @{ formatVersion = 1; kind = 'builtin'; name = 'Check builtin'; themeId = 'eye-photo' }; body = [byte[]]@() },
    @{ name = 'media'; kind = 'image'; header = @{ formatVersion = 1; kind = 'media'; name = 'Check picture'; media = @{ mime = 'image/png'; kind = 'image'; length = (Get-Item $png).Length }; style = @{}; links = $null }; body = [IO.File]::ReadAllBytes($png) },
    @{ name = 'code'; kind = 'code'; header = $null; body = [Text.Encoding]::UTF8.GetBytes($scene) }
  )
  $cases[2].header = @{ formatVersion = 1; kind = 'code'; name = 'Check code'; code = @{ length = $cases[2].body.Length; reacts = @('pointer'); grid = @{ cols = 40; rows = 16 } } }

  foreach ($c in $cases) {
    $zrak = Join-Path $work "$($c.name).zrak"
    $player = Join-Path $work "$($c.name).exe"
    $marker = Join-Path $work "$($c.name)-marker.json"
    $stats = Join-Path $work "$($c.name)-stats.json"
    Write-Setup $zrak $c.header $c.body
    $made = Invoke-Timed $Exe @('--make-player', "`"$player`"", '--make-player-from', "`"$zrak`"") 60
    $row = [ordered]@{ case = $c.name; made = ($made -eq 0 -and (Test-Path $player)); sizeMB = 0; exit = $null; branch = $false; scene = ''; frames = 0 }
    if ($row.made) {
      $row.sizeMB = [math]::Round((Get-Item $player).Length / 1MB, 2)
      $row.exit = Invoke-Timed $player @('--duration', "$Seconds", '--player-marker', "`"$marker`"", '--stats-file', "`"$stats`"") ($Seconds + 40)
      $m = Read-JsonFile $marker
      $s = Read-JsonFile $stats
      if ($m) { $row.branch = ($m.player -eq $true -and $m.kind -eq $c.kind); $row.scene = $m.scene }
      if ($s -and $s.page) { $row.frames = [int]$s.page.frames }
    }
    $rows.Add([pscustomobject]$row)
    if (-not $row.made) { $failures.Add("$($c.name): the player was not written") }
    elseif ($row.exit -ne 0) { $failures.Add("$($c.name): exit code $($row.exit)") }
    elseif (-not $row.branch) { $failures.Add("$($c.name): it did not take the player branch") }
    elseif ($row.scene -ne 'running') { $failures.Add("$($c.name): the scene state is '$($row.scene)'") }
    elseif ($row.frames -lt 1) { $failures.Add("$($c.name): no frames were drawn") }
  }

  # A damaged copy: one byte of the setup flipped. It must say so and exit without opening anything.
  $bad = Join-Path $work 'damaged.exe'
  Copy-Item (Join-Path $work 'builtin.exe') $bad
  $bytes = [IO.File]::ReadAllBytes($bad)
  $bytes[$bytes.Length - 20 - 10] = $bytes[$bytes.Length - 20 - 10] -bxor 0xFF
  [IO.File]::WriteAllBytes($bad, $bytes)
  $code = Invoke-Timed $bad @('--duration', '5') 30
  $rows.Add([pscustomobject][ordered]@{ case = 'damaged'; made = $true; sizeMB = [math]::Round($bytes.Length / 1MB, 2); exit = $code; branch = $false; scene = ''; frames = 0 })
  if ($code -ne 3) { $failures.Add("damaged: expected exit code 3, got $code") }

  $after = if (Test-Path $settings) { (Get-Item $settings).LastWriteTimeUtc.Ticks } else { 0 }
  if ($after -ne $settingsBefore) { $failures.Add('the launcher settings file changed') }
  $left = @(Get-ChildItem ([IO.Path]::GetTempPath()) -Filter 'zrak-player-[0-9]*' -Directory -ErrorAction SilentlyContinue)
  if ($left.Count -gt 0) { $failures.Add("extracted files were left in the temp folder: $($left.Name -join ', ')") }
  $rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
}
catch { $failures.Add($_.Exception.Message) }
finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
if ($failures.Count -gt 0) { $failures | ForEach-Object { Write-Host "FAIL $_" }; Write-Host 'FAILED'; exit 1 }
Write-Host 'OK'
