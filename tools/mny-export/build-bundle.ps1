# Prepares what the installed app needs for importing .mny files (src-tauri bundles it as
# the resource folder "mny-export"): a small Java runtime made with jlink, the Jackcess
# libraries and the compiled exporter. Run once before `pnpm app:build`.
# Needs a full JDK 21 (tools\jdk, or JAVA_HOME as on GitHub Actions) and tools\lib (jackcess,
# jackcess-encrypt, bcprov; fetch-libs.ps1 downloads them).
# Runs on Windows (Windows PowerShell or pwsh) and on macOS (pwsh); the
# runtime is made for the system and processor it runs on, or for the one whose modules
# -Jmods points to (the jmods folder of a JDK 21 for it).
param([string]$Jmods)
$ErrorActionPreference = 'Stop'
$onWindows = $env:OS -eq 'Windows_NT'
$exe = if ($onWindows) { '.exe' } else { '' }
$sep = [IO.Path]::PathSeparator
$tools = Resolve-Path (Join-Path $PSScriptRoot '..')
$lib = Join-Path $tools 'lib'
$jdk = Join-Path $tools 'jdk'
if (-not (Test-Path (Join-Path $jdk "bin/jlink$exe"))) {
    if (-not $env:JAVA_HOME) { throw 'No JDK: put JDK 21 in tools\jdk or set JAVA_HOME.' }
    $jdk = $env:JAVA_HOME
}
$javac = Join-Path $jdk "bin/javac$exe"
$jlink = Join-Path $jdk "bin/jlink$exe"
if (-not (Test-Path (Join-Path $lib '*.jar'))) { & (Join-Path $PSScriptRoot 'fetch-libs.ps1') }
$dist  = Join-Path $PSScriptRoot 'dist'
if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
New-Item -ItemType Directory -Force (Join-Path $dist 'lib'), (Join-Path $dist 'classes') | Out-Null

$jars = Get-ChildItem (Join-Path $lib '*.jar')
$cp = ($jars | ForEach-Object FullName) -join $sep
& $javac -cp $cp -d (Join-Path $dist 'classes') (Join-Path $PSScriptRoot 'MnyExport.java')
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }
Copy-Item $jars.FullName (Join-Path $dist 'lib')

# Modules found with: jdeps --print-module-deps -cp "tools/lib/*" tools/lib/*.jar mny-export/classes
$modules = if ($Jmods) { @('--module-path', (Resolve-Path $Jmods).Path) } else { @() }
& $jlink @modules --add-modules java.base,java.naming,java.scripting,java.sql `
    --strip-debug --no-header-files --no-man-pages --compress=zip-6 --output (Join-Path $dist 'runtime')
if ($LASTEXITCODE -ne 0) { throw 'jlink failed' }
$size = (Get-ChildItem -Recurse $dist | Measure-Object Length -Sum).Sum / 1MB
"Ready: $dist ({0:N0} MB)" -f $size
