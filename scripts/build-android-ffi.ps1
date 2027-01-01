# Build Android native library (libmaai_ffi.so) + generate UniFFI Kotlin bindings.
# Prerequisites:
#   rustup target add aarch64-linux-android x86_64-linux-android
#   cargo install cargo-ndk uniffi-bindgen-cli
#   Android NDK installed (ANDROID_NDK_HOME set)

$ErrorActionPreference = "Stop"

Write-Host "==> Building maai-ffi for Android (arm64-v8a & x86_64)..."
cargo ndk `
    -t arm64-v8a `
    -t x86_64 `
    -o apps/android/app/src/main/jniLibs `
    build -p maai-ffi --release

Write-Host "==> Generating Kotlin UniFFI bindings..."
cargo run -p maai-ffi --features uniffi/cli --bin uniffi-bindgen generate `
    --library target/aarch64-linux-android/release/libmaai_ffi.so `
    --language kotlin `
    --out-dir apps/android/app/src/main/java

Write-Host "==> Done! Open apps/android in Android Studio to run or assemble APK."
