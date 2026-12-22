$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "== Building AppleNeteaseMusic.exe into $PSScriptRoot ==" -ForegroundColor Cyan

# Back up live custom.css if present
$skinBackup = $null
if (Test-Path "custom.css") {
    $skinBackup = Get-Content -Raw -Encoding UTF8 "custom.css"
}

Remove-Item -Recurse -Force "build" -ErrorAction SilentlyContinue

python -m PyInstaller `
  --noconfirm `
  --clean `
  --onefile `
  --windowed `
  --distpath "." `
  --name "AppleNeteaseMusic" `
  --icon "icon.ico" `
  --add-data "ui;ui" `
  --add-data "icon.ico;." `
  --hidden-import "cache_manager" `
  --hidden-import "webview.platforms.edgechromium" `
  --hidden-import "clr_loader" `
  --hidden-import "pythonnet" `
  --hidden-import "qrcode" `
  --hidden-import "PIL" `
  desktop_app.py

if ($LASTEXITCODE -eq 0 -and (Test-Path "AppleNeteaseMusic.exe")) {
    Remove-Item -Recurse -Force "build" -ErrorAction SilentlyContinue
    if ($null -ne $skinBackup -and -not (Test-Path "custom.css")) {
        Set-Content -Path "custom.css" -Value $skinBackup -Encoding UTF8 -NoNewline
    }
    $sz = [math]::Round((Get-Item "AppleNeteaseMusic.exe").Length / 1MB, 2)
    Write-Host "== Done! $PSScriptRoot\AppleNeteaseMusic.exe ($sz MB) ==" -ForegroundColor Green
} else {
    throw "PyInstaller build failed (exit $LASTEXITCODE)"
}
