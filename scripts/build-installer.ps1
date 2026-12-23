# Builds the Windows installer (NSIS setup .exe, with its update signature .sig) into
# apps\money\src-tauri\target\release\bundle\.
#
#   pnpm app:installer            unsigned build
#   pnpm app:installer -- -Sign   signed with apps\money\src-tauri\tauri.sign.conf.json
#                                 (copy tauri.sign.example.json and fill in the certificate)
#
# Before the build:
#   - the .mny importer runtime (tools\mny-export\dist) is made if it is missing;
#   - without apps\money\src-tauri\google-client.json the app is built without a Gmail
#     client (Gmail can still be connected with your own Client ID in Settings);
#   - without apps\money\src-tauri\google-drive-client.json it does not offer sync through
#     Google Drive.
param(
    [switch]$Sign,
    [switch]$RefreshTools
)
$ErrorActionPreference = 'Stop'
$root  = Resolve-Path (Join-Path $PSScriptRoot '..')
$tauri = Join-Path $root 'apps\money\src-tauri'
$dist  = Join-Path $root 'tools\mny-export\dist'

if ($RefreshTools -or -not (Test-Path (Join-Path $dist 'runtime\bin\java.exe'))) {
    Write-Host '== Java runtime and libraries for .mny import' -ForegroundColor Cyan
    & (Join-Path $root 'tools\mny-export\build-bundle.ps1')
}

Write-Host '== Third-party notices' -ForegroundColor Cyan
& node (Join-Path $root 'scripts\third-party-notices.mjs')
if ($LASTEXITCODE -ne 0) { throw 'third-party-notices.mjs failed' }

if (-not (Test-Path (Join-Path $tauri 'google-client.json'))) {
    Write-Warning 'google-client.json not found: the installer will not contain a Gmail client.'
}
if (-not (Test-Path (Join-Path $tauri 'google-drive-client.json'))) {
    Write-Warning 'google-drive-client.json not found: the installer will not offer sync through Google Drive.'
}

$buildArgs = @('--filter', 'money', 'tauri', 'build')

# Update signatures (.sig next to the installers, checked by the app's updater against the
# public key in tauri.conf.json). The private key: TAURI_SIGNING_PRIVATE_KEY (GitHub secret),
# or locally %USERPROFILE%\.tauri\money-assistant.key. Without it, no update files are made.
$updaterKey = Join-Path $env:USERPROFILE '.tauri\money-assistant.key'
if (-not $env:TAURI_SIGNING_PRIVATE_KEY -and (Test-Path $updaterKey)) {
    $env:TAURI_SIGNING_PRIVATE_KEY = $updaterKey
}
if ($env:TAURI_SIGNING_PRIVATE_KEY) {
    # The key has no password; CI makes tauri use the empty one instead of asking.
    $env:CI = 'true'
} else {
    Write-Warning 'No update signing key: building without update files (.sig).'
    # A file, not inline JSON: Windows PowerShell drops the quotes from native arguments.
    $noUpdater = Join-Path $env:TEMP 'money-assistant-no-updater.json'
    Set-Content -LiteralPath $noUpdater -Value '{"bundle":{"createUpdaterArtifacts":false}}' -Encoding ascii
    $buildArgs += @('--config', $noUpdater)
}
if ($Sign) {
    $signConf = Join-Path $tauri 'tauri.sign.conf.json'
    if (-not (Test-Path $signConf)) { throw "Missing $signConf (copy tauri.sign.example.json and fill it in)." }
    $buildArgs += @('--config', $signConf)
}

$version = (Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json).version
Write-Host "== Building Money Assistant $version" -ForegroundColor Cyan
Push-Location $root
try {
    & pnpm @buildArgs
    if ($LASTEXITCODE -ne 0) { throw 'tauri build failed' }
} finally {
    Pop-Location
}

$bundle = Join-Path $tauri 'target\release\bundle'
Write-Host '== Installers' -ForegroundColor Cyan
Get-ChildItem -Recurse $bundle -Include *-setup.exe, *.sig |
    Select-Object @{ n = 'File'; e = { $_.FullName } }, @{ n = 'MB'; e = { '{0:N1}' -f ($_.Length / 1MB) } } |
    Format-Table -AutoSize
