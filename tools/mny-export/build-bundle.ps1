# Prepares what the installed app needs for importing .mny files (src-tauri bundles it as
# the resource folder "mny-export"): a small Java runtime made with jlink, the Jackcess
# libraries and the compiled exporter. Run once before `pnpm app:build`.
# Needs a full JDK 21 (tools\jdk, or JAVA_HOME as on GitHub Actions) and tools\lib (jackcess,
# jackcess-encrypt, bcprov; fetch-libs.ps1 downloads them).
$ErrorActionPreference = 'Stop'
$tools = Resolve-Path (Join-Path $PSScriptRoot '..')
$jdk = Join-Path $tools 'jdk'
if (-not (Test-Path (Join-Path $jdk 'bin\jlink.exe'))) {
    if (-not $env:JAVA_HOME) { throw 'No JDK: put JDK 21 in tools\jdk or set JAVA_HOME.' }
    $jdk = $env:JAVA_HOME
}
if (-not (Test-Path "$tools\lib\*.jar")) { & (Join-Path $PSScriptRoot 'fetch-libs.ps1') }
$dist  = Join-Path $PSScriptRoot 'dist'
if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
New-Item -ItemType Directory -Force (Join-Path $dist 'lib'), (Join-Path $dist 'classes') | Out-Null

$cp = (Get-ChildItem "$tools\lib\*.jar" | ForEach-Object FullName) -join ';'
& "$jdk\bin\javac.exe" -cp $cp -d (Join-Path $dist 'classes') (Join-Path $PSScriptRoot 'MnyExport.java')
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }
Copy-Item "$tools\lib\*.jar" (Join-Path $dist 'lib')

# Modules found with: jdeps --print-module-deps -cp "tools/lib/*" tools/lib/*.jar mny-export/classes
& "$jdk\bin\jlink.exe" --add-modules java.base,java.naming,java.scripting,java.sql `
    --strip-debug --no-header-files --no-man-pages --compress=zip-6 --output (Join-Path $dist 'runtime')
if ($LASTEXITCODE -ne 0) { throw 'jlink failed' }
$size = (Get-ChildItem -Recurse $dist | Measure-Object Length -Sum).Sum / 1MB
"Ready: $dist ({0:N0} MB)" -f $size
