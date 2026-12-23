#requires -Version 7.2
# Run against an isolated copy, without opening the user's library or session.
param([string]$PlayerRoot = (Join-Path $PSScriptRoot '..'),[switch]$Sound,[string]$Binary)
$ErrorActionPreference='Stop'
$root = (Resolve-Path -LiteralPath $PlayerRoot).Path
$build = (New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot '..\build')).FullName
if (Get-Process -Name AppleNeteaseMusicTauri -ErrorAction SilentlyContinue) {throw 'A player is already running'}
$dir = Join-Path $build ('smoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path "$dir\data","$dir\cache\meta","$dir\cache\audio" | Out-Null
if (!$Binary) { $Binary = "$root\AppleNeteaseMusicTauri.exe" }
Copy-Item -LiteralPath $Binary,"$root\WebView2Loader.dll","$root\icon.ico" -Destination $dir
'{"closeBehavior":"exit","rememberPlayback":false,"preloadNext":false}' | Set-Content -Encoding utf8NoBOM -LiteralPath "$dir\data\client_config.json"
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
@{ts=$ts;data=@{dailyTitle='Offline test';dailySongs=@();playlists=@()}} | ConvertTo-Json -Depth 6 -Compress | Set-Content -Encoding utf8NoBOM -LiteralPath "$dir\cache\meta\home_0.json"
@{ts=$ts;data=@{lines=@(@{start=0;text='offline lyric';words=@()})}} | ConvertTo-Json -Depth 6 -Compress | Set-Content -Encoding utf8NoBOM -LiteralPath "$dir\cache\meta\lyric_42.json"
$songs = foreach ($index in 1..160) {
    @{
        id=$index; title="曲目 $index"; artist='测试歌手'; album='离线歌单'
        duration=240; fee=0; isVip=$false; liked=($index % 3 -eq 0); source='netease'
        coverUrl="https://example.invalid/$index.jpg?param=640y640"
        coverThumb="https://example.invalid/$index.jpg?param=160y160"
    }
}
@{ts=$ts;data=@{playlist=@{id=11;name='测试'};songs=$songs}} |
    ConvertTo-Json -Depth 6 -Compress | Set-Content -Encoding utf8NoBOM -LiteralPath "$dir\cache\meta\pl_11_160.json"
[IO.File]::WriteAllBytes("$dir\cache\audio\42_exhigh.mp3",[byte[]]::new(32768))
if ($Sound) {
    '{"closeBehavior":"exit","rememberPlayback":false,"preloadNext":true}' | Set-Content -Encoding utf8NoBOM -LiteralPath "$dir\data\client_config.json"
    # Keep the existing Range fixture length. The decoder probes the container.
    $wav = [byte[]]::new(32768)
    [Text.Encoding]::ASCII.GetBytes('RIFF').CopyTo($wav,0)
    [Text.Encoding]::ASCII.GetBytes('WAVEfmt ').CopyTo($wav,8)
    [Text.Encoding]::ASCII.GetBytes('data').CopyTo($wav,36)
    $fields = @{4=32760;16=16;20=65537;24=8000;28=16000;32=1048578;40=32724}
    foreach ($offset in $fields.Keys) { [BitConverter]::GetBytes([int]$fields[$offset]).CopyTo($wav,$offset) }
    [IO.File]::WriteAllBytes("$dir\cache\audio\42_exhigh.mp3",$wav)
    New-Item -ItemType Directory -Path "$dir\ui" | Out-Null
    $app = [IO.File]::ReadAllText("$root\ui\app.js").Replace("init();","window.ready = init();")
    $test = [IO.File]::ReadAllText("$PSScriptRoot\sound.js")
    $report = @'
window.ready.then(() => testSound(true)).then(
  s => "PASS " + s, e => "FAIL " + e.message + " " + e.stack
).then(data => window.pywebview.api.store({action:"queue",key:"saved",data}));
'@
    [IO.File]::WriteAllText("$dir\ui\app.js", (@($app,$test,$report) -join [Environment]::NewLine))
}
$exe = Join-Path $dir 'AppleNeteaseMusicTauri.exe'
$proc = Start-Process -FilePath $exe -WorkingDirectory $dir -WindowStyle Hidden -PassThru
try {
    $url='http://127.0.0.1:18765'
    $health=$null
    for ($i=0;$i -lt 30 -and !$health;$i++) {
        Start-Sleep -Milliseconds 200
        if ($proc.HasExited) {throw "Player exited $($proc.ExitCode)"}
        try {$health = Invoke-RestMethod "$url/api/health" -TimeoutSec 1} catch {}
    }
    if (!$health -or $health.appRoot -ne $dir) {throw 'Did not find isolated player'}
    if ((Invoke-RestMethod "$url/api/home").dailyTitle -ne 'Offline test') {throw 'home'}
    if ((Invoke-RestMethod "$url/api/song/lyrics?id=42").lines[0].text -ne 'offline lyric') {throw 'lyric'}
    if (!(Invoke-RestMethod "$url/api/song/url?id=42&level=exhigh").cached) {throw 'audio'}
    $audio=Invoke-WebRequest "$url/api/proxy/audio?id=42&level=exhigh" -Headers @{Range='bytes=1024-2047'}
    if ($audio.StatusCode -ne 206 -or $audio.RawContentLength -ne 1024) {throw 'range'}
    if ($null -ne (Invoke-RestMethod "$url/api/client/config?stats=0").stats) {throw 'config'}
    if ((Invoke-RestMethod "$url/api/client/config").stats.totalFiles -ne 4) {throw 'cache stats'}
    $fallback = Invoke-RestMethod "$url/api/song/url?id=42&level=hires&offline=1"
    if (!$fallback.cached -or $fallback.level -ne 'exhigh') {throw 'offline quality fallback'}
    if ((Invoke-RestMethod "$url/api/song/url?id=42&level=exhigh&ext=flac&offline=1").ok) {throw 'wrong file variant'}
    $assets = @('index.html') + @([regex]::Matches([IO.File]::ReadAllText("$root\ui\index.html"),'(?:src|href)="([a-z0-9/-]+\.(?:js|css))"') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -notlike '/*' })
    foreach ($asset in $assets) {
        if ($Sound -and $asset -eq 'app.js') {continue}
        $js=Invoke-WebRequest "$url/$asset"
        if ([Text.Encoding]::UTF8.GetString($js.RawContentStream.ToArray()) -cne [IO.File]::ReadAllText("$root\ui\$asset")) {throw "embedded asset mismatch: $asset"}
    }
    foreach ($cmd in 'toggle_ontop','report_listening','account_level','library','audio','cached_audio','store','pcm?id=1') {
        $forbidden = Invoke-WebRequest "$url/api/win/$cmd" -Method Post -SkipHttpErrorCheck
        if ($forbidden.StatusCode -ne 403) {throw "token guard: $cmd"}
    }
    for ($i=0;$i -lt 30 -and !$proc.MainWindowHandle.ToInt64();$i++) { Start-Sleep -Milliseconds 200; $proc.Refresh() }
    if (!$proc.MainWindowHandle.ToInt64()) {throw 'no window'}
    Start-Sleep -Seconds 1
    if ($Sound) {
        $db = "$dir\data\library.sqlite3"
        $result = $null
        for ($i=0;$i -lt 60 -and !$result;$i++) {
            Start-Sleep -Milliseconds 300
            if (Test-Path -LiteralPath $db) {
                $result = python -X utf8 -c "import sqlite3,sys,json; row=sqlite3.connect(sys.argv[1]).execute('SELECT data FROM snapshots WHERE name=?',('saved',)).fetchone(); val=row and json.loads(row[0]); print(val if isinstance(val,str) else '')" $db
            }
        }
        if ($result -notlike 'PASS *') {throw "Desktop audio test: $result"}
        Write-Output $result
    }
    $http = [System.Net.Http.HttpClient]::new()
    try {
        $http.Timeout = [TimeSpan]::FromSeconds(5)
        $uri = "$url/api/playlist/detail?id=11&limit=160"
        $timer = [System.Diagnostics.Stopwatch]::new()
        $samples = foreach ($i in 1..110) {
            $timer.Restart()
            $data = $http.GetByteArrayAsync($uri).GetAwaiter().GetResult()
            $timer.Stop()
            if ($i -eq 1) {
                $result = [Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json
                if ($result.songs.Count -ne 160 -or $result.songs[159].id -ne 160) { throw 'playlist contents' }
                $reference = [Convert]::ToBase64String($data)
            }
            if ($reference -cne [Convert]::ToBase64String($data)) { throw 'inconsistent playlist response' }
            if ($i -gt 10) { ($timer.Elapsed.TotalMilliseconds * 1000) }
        }
        $sorted = @($samples | Sort-Object)
        $median = [math]::Round(($sorted[49] + $sorted[50]) / 2, 1)
        $p95 = [math]::Round($sorted[94], 1)
        Write-Output "playlist: $($data.Length) bytes, n=100, median=$median us, p95=$p95 us"
        Write-Output ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($data)))
    } finally {
        $http.Dispose()
    }
    $proc.Refresh()
    if (!$proc.CloseMainWindow() -or !$proc.WaitForExit(6000) -or $proc.ExitCode -ne 0) {throw 'graceful exit'}
    Write-Output "PASS: window, embedded app.js, cached homepage/lyrics/audio, HTTP 206, config, stats, 403, graceful exit"
} finally {
    if (!$proc.HasExited) {
        $proc.Refresh()
        [void]$proc.CloseMainWindow()
        if (!$proc.WaitForExit(6000)) {
            if ($proc.Path -eq $exe) { Stop-Process -InputObject $proc -Force }
        }
    }
    $testPath = (Resolve-Path -LiteralPath $dir).Path
    if ((Split-Path $testPath -Parent) -eq $build -and (Split-Path $testPath -Leaf) -match '^smoke-[0-9a-f]{32}$') {
        Start-Sleep -Milliseconds 500
        Remove-Item -LiteralPath $testPath -Recurse -Force
    }
}
