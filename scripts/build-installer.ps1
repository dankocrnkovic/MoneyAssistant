# Builds the Windows installers (NSIS setup .exe and .msi) into
# apps\money\src-tauri\target\release\bundle\.
#
#   pnpm app:installer            unsigned build
#   pnpm app:installer -- -Sign   signed with apps\money\src-tauri\tauri.sign.conf.json
#                                 (copy tauri.sign.example.json and fill in the certificate)
#
# Before the build:
#   - the .mny importer runtime (tools\mny-export\dist) is made if it is missing;
#   - without apps\money\src-tauri\google-client.json the app is built without a Gmail
#     client (Gmail can still be connected with your own Client ID in Settings).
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

if (-not (Test-Path (Join-Path $tauri 'google-client.json'))) {
    Write-Warning 'google-client.json not found: the installer will not contain a Gmail client.'
}

$buildArgs = @('--filter', 'money', 'tauri', 'build')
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
Get-ChildItem -Recurse $bundle -Include *.exe, *.msi |
    Select-Object @{ n = 'File'; e = { $_.FullName } }, @{ n = 'MB'; e = { '{0:N1}' -f ($_.Length / 1MB) } } |
    Format-Table -AutoSize
