# Downloads the Java libraries for the .mny import (Jackcess, Jackcess Encrypt, Bouncy Castle)
# from Maven Central into tools\lib and checks each against its known SHA-256.
$ErrorActionPreference = 'Stop'
$lib = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')) 'lib'
New-Item -ItemType Directory -Force $lib | Out-Null
$jars = @(
    @{ Path = 'com/healthmarketscience/jackcess/jackcess/5.0.4/jackcess-5.0.4.jar'
       Sha256 = '19a7494a56f439a57fda85c059b019b665802085cec5ae8186d1e028cc1bdfbc' },
    @{ Path = 'com/healthmarketscience/jackcess/jackcess-encrypt/5.0.2/jackcess-encrypt-5.0.2.jar'
       Sha256 = '6dbb05c767a15edd33fad0ca1d054767e71992748f2cba11d227bac00d4e648d' },
    @{ Path = 'org/bouncycastle/bcprov-jdk18on/1.86/bcprov-jdk18on-1.86.jar'
       Sha256 = '2af190b300cbb0b35e248ccf5f4a06b6072030aeb3da7a98ec73abe5b4cb371f' }
)
foreach ($jar in $jars) {
    $file = Join-Path $lib (Split-Path $jar.Path -Leaf)
    if (-not (Test-Path $file)) {
        Invoke-WebRequest -UseBasicParsing "https://repo1.maven.org/maven2/$($jar.Path)" -OutFile $file
    }
    $hash = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
    if ($hash -ne $jar.Sha256) { Remove-Item $file; throw "SHA-256 mismatch for $file" }
    "OK  $file"
}
