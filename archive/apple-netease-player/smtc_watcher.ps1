param(
  [string]$DataDir = $PSScriptRoot
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function AwaitOp($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(4000) | Out-Null
  return $netTask.Result
}

[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null

$statePath = Join-Path $DataDir "smtc_state.json"
$stateTmp  = Join-Path $DataDir "smtc_state.json.tmp"
$coverPath = Join-Path $DataDir "smtc_cover.bin"
$cmdPath   = Join-Path $DataDir "smtc_cmd.json"

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-State($obj) {
  try {
    $json = $obj | ConvertTo-Json -Depth 4 -Compress
    [System.IO.File]::WriteAllText($stateTmp, $json, $utf8NoBom)
    Move-Item -Path $stateTmp -Destination $statePath -Force
  } catch {}
}

function Save-Thumbnail($thumbRef) {
  if ($null -eq $thumbRef) { return @{ ok = $false; contentType = "" } }
  try {
    $stream = AwaitOp ($thumbRef.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if ($null -eq $stream) { return @{ ok = $false; contentType = "" } }
    $ct = [string]$stream.ContentType
    $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
    $ms = New-Object System.IO.MemoryStream
    $netStream.CopyTo($ms)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $netStream.Dispose()
    if ($bytes.Length -gt 128) {
      [System.IO.File]::WriteAllBytes($coverPath, $bytes)
      return @{ ok = $true; contentType = $(if ($ct) { $ct } else { "image/jpeg" }) }
    }
  } catch {}
  return @{ ok = $false; contentType = "" }
}

function Pick-Session($mgr) {
  $list = @($mgr.GetSessions())
  if ($list.Count -eq 0) { return $null }
  # Prefer NetEase Cloud Music session if present
  foreach ($s in $list) {
    $id = [string]$s.SourceAppUserModelId
    if ($id -match "cloudmusic|netease|163") {
      return $s
    }
  }
  $cur = $mgr.GetCurrentSession()
  if ($cur) { return $cur }
  return $list[0]
}

$mgr = AwaitOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
if ($null -eq $mgr) {
  Write-State @{ connected = $false; error = "SMTC manager unavailable"; updatedAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  exit 1
}

$lastTrackKey = ""
$hasCover = $false
$coverContentType = "image/jpeg"
$coverVersion = 0

while ($true) {
  try {
    $session = Pick-Session $mgr

    # Handle incoming control commands first
    if (Test-Path $cmdPath) {
      $cmdRaw = [System.IO.File]::ReadAllText($cmdPath, $utf8NoBom)
      Remove-Item $cmdPath -Force -ErrorAction SilentlyContinue
      if ($session -and $cmdRaw) {
        $cmd = $cmdRaw | ConvertFrom-Json
        switch ($cmd.action) {
          "toggle" { AwaitOp ($session.TryTogglePlayPauseAsync()) ([bool]) | Out-Null }
          "play"   { AwaitOp ($session.TryPlayAsync()) ([bool]) | Out-Null }
          "pause"  { AwaitOp ($session.TryPauseAsync()) ([bool]) | Out-Null }
          "next"   { AwaitOp ($session.TrySkipNextAsync()) ([bool]) | Out-Null }
          "prev"   { AwaitOp ($session.TrySkipPreviousAsync()) ([bool]) | Out-Null }
          "seek"   {
            if ($null -ne $cmd.position) {
              $ticks = [long]([double]$cmd.position * 10000000)
              AwaitOp ($session.TryChangePlaybackPositionAsync($ticks)) ([bool]) | Out-Null
            }
          }
        }
      }
      # Re-fetch session state promptly after command
      $session = Pick-Session $mgr
    }

    $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

    if ($null -eq $session) {
      $lastTrackKey = ""
      Write-State @{
        connected = $false
        sourceAppId = ""
        isNetease = $false
        title = ""
        artist = ""
        album = ""
        playbackStatus = "Closed"
        isPlaying = $false
        position = 0
        duration = 0
        hasCover = $false
        coverContentType = ""
        coverVersion = $coverVersion
        updatedAtMs = $nowMs
      }
    } else {
      $appId = [string]$session.SourceAppUserModelId
      $isNetease = $appId -match "cloudmusic|netease|163"
      $pb = $session.GetPlaybackInfo()
      $tl = $session.GetTimelineProperties()
      $props = AwaitOp ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])

      $title  = if ($props -and $props.Title)      { [string]$props.Title }      else { "" }
      $artist = if ($props -and $props.Artist)     { [string]$props.Artist }     else { "" }
      $album  = if ($props -and $props.AlbumTitle) { [string]$props.AlbumTitle } else { "" }
      $status = if ($pb) { [string]$pb.PlaybackStatus } else { "Unknown" }
      $isPlaying = ($status -eq "Playing")

      $pos = if ($tl) { [double]$tl.Position.TotalSeconds } else { 0 }
      $dur = if ($tl) { [double]$tl.EndTime.TotalSeconds }  else { 0 }
      $canSeek = if ($pb -and $pb.Controls) { [bool]$pb.Controls.IsPlaybackPositionEnabled } else { $false }

      $trackKey = "$appId|$title|$artist|$album"
      if ($title -and ($trackKey -ne $lastTrackKey)) {
        $lastTrackKey = $trackKey
        $saved = Save-Thumbnail ($props.Thumbnail)
        $hasCover = [bool]$saved.ok
        if ($saved.contentType) { $coverContentType = [string]$saved.contentType }
        $coverVersion++
      }

      Write-State @{
        connected = [bool]($title.Length -gt 0)
        sourceAppId = $appId
        isNetease = [bool]$isNetease
        title = $title
        artist = $artist
        album = $album
        playbackStatus = $status
        isPlaying = $isPlaying
        position = [Math]::Round($pos, 2)
        duration = [Math]::Round($dur, 2)
        canSeek = $canSeek
        hasCover = $hasCover
        coverContentType = $coverContentType
        coverVersion = $coverVersion
        trackKey = $trackKey
        updatedAtMs = $nowMs
      }
    }
  } catch {
    # Keep watcher alive across transient session switches
  }

  Start-Sleep -Milliseconds 420
}
