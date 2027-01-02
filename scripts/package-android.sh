#!/usr/bin/env bash
# Package Maai · 间合 for Android via NSH CLI (macOS / Linux).
# Prerequisites:
#   - Rust 1.97+ with target: rustup +1.97.0 target add aarch64-linux-android
#   - Android SDK (ANDROID_HOME) with platforms;android-36, build-tools, platform-tools
#   - Android NDK (ANDROID_NDK_HOME) and JDK 17+
#
# Usage:
#   ./scripts/package-android.sh [--abi arm64-v8a] [--format apk|aab] [--keystore path] [--key-alias alias] [--run]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT_DIR/apps/nsh"

ABI="${MAAI_ANDROID_ABI:-arm64-v8a}"
FORMAT="${MAAI_ANDROID_FORMAT:-apk}"
RUN_AFTER=0
KEYSTORE="${MAAI_ANDROID_KEYSTORE:-}"
KEY_ALIAS="${MAAI_ANDROID_KEY_ALIAS:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --abi) ABI="$2"; shift 2 ;;
    --format) FORMAT="$2"; shift 2 ;;
    --keystore) KEYSTORE="$2"; shift 2 ;;
    --key-alias) KEY_ALIAS="$2"; shift 2 ;;
    --run) RUN_AFTER=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.97.0}"

echo "==> Checking TypeScript & Rust native module..."
(cd "$APP_DIR" && nsh check)

PKG_ARGS=(package --target android --abi "$ABI" --format "$FORMAT")
if [[ -n "$KEYSTORE" ]]; then
  PKG_ARGS+=(--keystore "$KEYSTORE")
fi
if [[ -n "$KEY_ALIAS" ]]; then
  PKG_ARGS+=(--key-alias "$KEY_ALIAS")
fi
if [[ "$RUN_AFTER" -eq 1 ]]; then
  PKG_ARGS+=(--run)
fi

echo "==> Packaging Android ($FORMAT, abi=$ABI)..."
(cd "$APP_DIR" && nsh "${PKG_ARGS[@]}")
echo "==> Done: $APP_DIR/.nsh/out"
