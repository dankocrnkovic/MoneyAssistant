# Prepares what the installed app needs for importing .mny files (src-tauri bundles it as
# the resource folder "mny-export"): a small Java runtime made with jlink, the Jackcess
# libraries and the compiled exporter. Run once before `pnpm app:build`.
# Needs tools\jdk (full JDK 21) and tools\lib (jackcess, jackcess-encrypt, bcprov), as for export.ps1.
$ErrorActionPreference = 'Stop'
$tools = Resolve-Path (Join-Path $PSScriptRoot '..')
$dist  = Join-Path $PSScriptRoot 'dist'
if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
New-Item -ItemType Directory -Force (Join-Path $dist 'lib'), (Join-Path $dist 'classes') | Out-Null

$cp = (Get-ChildItem "$tools\lib\*.jar" | ForEach-Object FullName) -join ';'
& "$tools\jdk\bin\javac.exe" -cp $cp -d (Join-Path $dist 'classes') (Join-Path $PSScriptRoot 'MnyExport.java')
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }
Copy-Item "$tools\lib\*.jar" (Join-Path $dist 'lib')

# Modules found with: jdeps --print-module-deps -cp "tools/lib/*" tools/lib/*.jar mny-export/classes
& "$tools\jdk\bin\jlink.exe" --add-modules java.base,java.naming,java.scripting,java.sql `
    --strip-debug --no-header-files --no-man-pages --compress=zip-6 --output (Join-Path $dist 'runtime')
if ($LASTEXITCODE -ne 0) { throw 'jlink failed' }
$size = (Get-ChildItem -Recurse $dist | Measure-Object Length -Sum).Sum / 1MB
"Ready: $dist ({0:N0} MB)" -f $size
