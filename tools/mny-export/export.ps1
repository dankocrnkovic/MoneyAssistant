# Exports a Microsoft Money .mny file to data/raw/*.jsonl and data/money_raw.sqlite.
# Usage:  .\tools\mny-export\export.ps1 [-Mny .\Money2023.mny]
# If the .mny file has a password:  $env:MNY_PASSWORD = '...'  before running.
param(
    [string]$Mny = (Join-Path $PSScriptRoot '..\..\Money2023.mny')
)
$ErrorActionPreference = 'Stop'
$root  = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$tools = Join-Path $root 'tools'
$cp = @(
    "$tools\lib\jackcess-5.0.4.jar",
    "$tools\lib\jackcess-encrypt-5.0.2.jar",
    "$tools\lib\bcprov-jdk18on-1.86.jar"
) -join ';'
$classes = Join-Path $PSScriptRoot 'classes'
$raw = Join-Path $root 'data\raw'

& "$tools\jdk\bin\javac.exe" -cp $cp -d $classes (Join-Path $PSScriptRoot 'MnyExport.java')
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }
& "$tools\jdk\bin\java.exe" -cp "$cp;$classes" MnyExport $Mny $raw
if ($LASTEXITCODE -ne 0) { throw 'export failed' }
python -I (Join-Path $PSScriptRoot 'load_sqlite.py') $raw (Join-Path $root 'data\money_raw.sqlite')
