# Builds the Windows installer (NSIS setup .exe, with its update signature .sig) into
# apps\money\src-tauri\target\release\bundle\.
#
#   pnpm app:installer            unsigned build
#   pnpm app:installer -- -Sign   signed with apps\money\src-tauri\tauri.sign.conf.json
#                                 (copy tauri.sign.example.json and fill in the certificate)
#
# The build has two halves, and .github\workflows\release.yml runs them as two steps:
#   -NoBundle     only compiles the app. This runs the build scripts of every dependency, so the
#                 update key is never in its environment.
#   -BundleOnly   only packages what was compiled, and signs the installer with the update key.
#
# Before the build:
#   - the .mny importer runtime (tools\mny-export\dist) is made if it is missing;
#   - without apps\money\src-tauri\google-drive-client.json the app does not offer sync through
#     Google Drive, and Gmail can be connected only with your own Client ID in Settings.
param(
    [switch]$Sign,
    [switch]$RefreshTools,
    [switch]$NoBundle,
    [switch]$BundleOnly
)
$ErrorActionPreference = 'Stop'
$root  = Resolve-Path (Join-Path $PSScriptRoot '..')
$tauri = Join-Path $root 'apps\money\src-tauri'
$dist  = Join-Path $root 'tools\mny-export\dist'

if ($NoBundle -and $BundleOnly) { throw 'Use -NoBundle or -BundleOnly, not both.' }

if (-not $BundleOnly) {
    if ($RefreshTools -or -not (Test-Path (Join-Path $dist 'runtime\bin\java.exe'))) {
        Write-Host '== Java runtime and libraries for .mny import' -ForegroundColor Cyan
        & (Join-Path $root 'tools\mny-export\build-bundle.ps1')
    }

    Write-Host '== Third-party notices' -ForegroundColor Cyan
    & node (Join-Path $root 'scripts\third-party-notices.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'third-party-notices.mjs failed' }

    if (-not (Test-Path (Join-Path $tauri 'google-drive-client.json'))) {
        Write-Warning 'google-drive-client.json not found: the installer will not offer sync through Google Drive and will not contain a Gmail client.'
    }
}

$config = @()

# Update signatures (.sig next to the installers, checked by the app's updater against the
# public key in tauri.conf.json). The private key: TAURI_SIGNING_PRIVATE_KEY (GitHub secret),
# or locally %USERPROFILE%\.tauri\money-assistant.key. Without it, no update files are made.
$key = $env:TAURI_SIGNING_PRIVATE_KEY
if (-not $NoBundle) {
    $updaterKey = Join-Path $env:USERPROFILE '.tauri\money-assistant.key'
    if (-not $key -and (Test-Path $updaterKey)) { $key = $updaterKey }
    if ($key) {
        # The key has no password; CI makes tauri use the empty one instead of asking.
        $env:CI = 'true'
    } else {
        Write-Warning 'No update signing key: building without update files (.sig).'
        # A file, not inline JSON: Windows PowerShell drops the quotes from native arguments.
        $noUpdater = Join-Path $env:TEMP 'money-assistant-no-updater.json'
        Set-Content -LiteralPath $noUpdater -Value '{"bundle":{"createUpdaterArtifacts":false}}' -Encoding ascii
        $config += @('--config', $noUpdater)
    }
}
if ($Sign) {
    $signConf = Join-Path $tauri 'tauri.sign.conf.json'
    if (-not (Test-Path $signConf)) { throw "Missing $signConf (copy tauri.sign.example.json and fill it in)." }
    $config += @('--config', $signConf)
}

# Runs the tauri CLI with the update key in its environment only when $UpdateKey is given.
function Invoke-Tauri([string[]]$Arguments, [string]$UpdateKey) {
    if ($UpdateKey) { $env:TAURI_SIGNING_PRIVATE_KEY = $UpdateKey } else { $env:TAURI_SIGNING_PRIVATE_KEY = $null }
    Push-Location $root
    try {
        & pnpm --filter money tauri @Arguments
        if ($LASTEXITCODE -ne 0) { throw "tauri $($Arguments[0]) failed" }
    } finally {
        Pop-Location
    }
}

$version = (Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json).version
if (-not $BundleOnly) {
    Write-Host "== Building Money Assistant $version" -ForegroundColor Cyan
    Invoke-Tauri (@('build', '--no-bundle') + $config) ''
}
if ($NoBundle) { return }

Write-Host "== Packaging Money Assistant $version" -ForegroundColor Cyan
Invoke-Tauri (@('bundle') + $config) $key

$bundle = Join-Path $tauri 'target\release\bundle'
Write-Host '== Installers' -ForegroundColor Cyan
Get-ChildItem -Recurse $bundle -Include *-setup.exe, *.sig |
    Select-Object @{ n = 'File'; e = { $_.FullName } }, @{ n = 'MB'; e = { '{0:N1}' -f ($_.Length / 1MB) } } |
    Format-Table -AutoSize
