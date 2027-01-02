# Package Maai · 间合 for Android via NSH CLI (Windows PowerShell).
# Prerequisites:
#   - Rust 1.97+ with target: rustup +1.97.0 target add aarch64-linux-android
#   - Android SDK (ANDROID_HOME) with platforms;android-36, build-tools, platform-tools
#   - Android NDK (ANDROID_NDK_HOME or under $ANDROID_HOME\ndk\<ver>)
#   - JDK 17+
#
# Usage:
#   .\scripts\package-android.ps1 [-Abi arm64-v8a] [-Format apk|aab] [-Keystore path] [-KeyAlias alias] [-Run]

param(
    [string]$Abi = "arm64-v8a",
    [ValidateSet("apk", "aab")]
    [string]$Format = "apk",
    [switch]$Run,
    [string]$Keystore = "",
    [string]$KeyAlias = "",
    [string]$Device = ""
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$AppDir = Join-Path $RootDir "apps\nsh"

if (-not $env:RUSTUP_TOOLCHAIN) {
    $env:RUSTUP_TOOLCHAIN = "1.97.0"
}

if (-not $env:ANDROID_HOME -and -not $env:ANDROID_SDK_ROOT) {
    $defaultSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
    if (Test-Path $defaultSdk) {
        $env:ANDROID_HOME = $defaultSdk
    } else {
        Write-Warning "ANDROID_HOME is not set and $defaultSdk was not found. Install Android SDK & NDK first."
    }
}

Push-Location $AppDir
try {
    Write-Host "==> Running nsh check..."
    nsh check
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    $argsList = @("package", "--target", "android", "--abi", $Abi, "--format", $Format)
    if ($Keystore) {
        $argsList += @("--keystore", $Keystore)
    }
    if ($KeyAlias) {
        $argsList += @("--key-alias", $KeyAlias)
    }
    if ($Run) {
        $argsList += "--run"
        if ($Device) {
            $argsList += @("--device", $Device)
        }
    }

    Write-Host "==> Running: nsh $($argsList -join ' ')"
    & nsh @argsList
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "==> Android package output: $(Join-Path $AppDir '.nsh\out')"
} finally {
    Pop-Location
}
