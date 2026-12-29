@echo off
setlocal enabledelayedexpansion
set CARGO_HOME=%USERPROFILE%\.cargo
set RUSTUP_HOME=%USERPROFILE%\.rustup
set "MODE=%~1"
if "%MODE%"=="" set "MODE=lite"

set "TOOLCHAIN_BIN="
if exist "%RUSTUP_HOME%\toolchains\stable-x86_64-pc-windows-msvc\bin\cargo.exe" (
  if exist "%RUSTUP_HOME%\toolchains\stable-x86_64-pc-windows-msvc\bin\rustc.exe" (
    set "TOOLCHAIN_BIN=%RUSTUP_HOME%\toolchains\stable-x86_64-pc-windows-msvc\bin"
  )
)
if not defined TOOLCHAIN_BIN (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%RUSTUP_HOME%\toolchains\*x86_64-pc-windows-msvc" 2^>nul') do (
    if not defined TOOLCHAIN_BIN (
      if exist "%RUSTUP_HOME%\toolchains\%%D\bin\cargo.exe" (
        if exist "%RUSTUP_HOME%\toolchains\%%D\bin\rustc.exe" (
          set "TOOLCHAIN_BIN=%RUSTUP_HOME%\toolchains\%%D\bin"
        )
      )
    )
  )
)
if defined TOOLCHAIN_BIN (
  set "PATH=%TOOLCHAIN_BIN%;%CARGO_HOME%\bin;%PATH%"
) else (
  set "PATH=%CARGO_HOME%\bin;%PATH%"
)

set "VCVARS="
for %%P in (
  "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvarsall.bat"
  "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvarsall.bat"
  "C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvarsall.bat"
  "C:\Program Files\Microsoft Visual Studio\2022\Enterprise\VC\Auxiliary\Build\vcvarsall.bat"
  "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvarsall.bat"
) do (
  if not defined VCVARS if exist %%~P set "VCVARS=%%~P"
)
if defined VCVARS (
  call "%VCVARS%" x64
) else (
  echo [BUILD] Warning: vcvarsall.bat not found, assuming MSVC is already in PATH.
)

cd /d "%~dp0"
echo [BUILD] mode: %MODE%
echo [BUILD] rustc:
rustc --version
cargo --version

if /i "%MODE%"=="fast" (
  echo [BUILD] starting fast no-bundle build ^(release-fast^)...
  call npm run tauri:build:fast
) else if /i "%MODE%"=="offline" (
  echo [BUILD] starting full offline build ^(with bundled ocr-runtime^)...
  set "MANGAREADER_REQUIRE_BUNDLED_OCR=1"
  call npm run tauri:build:offline
) else (
  echo [BUILD] starting lightweight NSIS build ^(zlib + ThinLTO^)...
  call npm run tauri:build
)
set "EXIT_CODE=%ERRORLEVEL%"
echo [BUILD] tauri build exit code: %EXIT_CODE%
exit /b %EXIT_CODE%
