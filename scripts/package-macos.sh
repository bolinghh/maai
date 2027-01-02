#!/usr/bin/env bash
# Package Maai · 间合 for macOS (AppKit) via NSH CLI.
# Usage:
#   ./scripts/package-macos.sh [--arch arm64|x86_64|universal] [--sign "-"] [--dmg] [--run]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT_DIR/apps/nsh"

ARCH="${MAAI_MACOS_ARCH:-arm64}"
SIGN_ID="${MAAI_MACOS_SIGN:--}"
MAKE_DMG=0
RUN_AFTER=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) ARCH="$2"; shift 2 ;;
    --sign) SIGN_ID="$2"; shift 2 ;;
    --dmg) MAKE_DMG=1; shift ;;
    --run) RUN_AFTER=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.97.0}"

echo "==> Checking TypeScript & Rust native module..."
(cd "$APP_DIR" && nsh check)

echo "==> Packaging macOS .app (arch=$ARCH)..."
PKG_ARGS=(package --target macos --arch "$ARCH")
if [[ -n "$SIGN_ID" ]]; then
  PKG_ARGS+=(--sign "$SIGN_ID")
fi
(cd "$APP_DIR" && nsh "${PKG_ARGS[@]}")

APP_BUNDLE="$(find "$APP_DIR/.nsh/out" -maxdepth 1 -name '*.app' | head -n 1)"
if [[ -z "$APP_BUNDLE" ]]; then
  echo "ERROR: .app bundle not found in $APP_DIR/.nsh/out" >&2
  exit 1
fi

# Bundle libpdfium.dylib if available in runtime/macos-* or MAAI_PDFIUM_PATH
PDFIUM_SRC="${MAAI_PDFIUM_PATH:-}"
if [[ -z "$PDFIUM_SRC" ]]; then
  if [[ "$ARCH" == "x86_64" && -f "$ROOT_DIR/runtime/macos-x64/libpdfium.dylib" ]]; then
    PDFIUM_SRC="$ROOT_DIR/runtime/macos-x64/libpdfium.dylib"
  elif [[ -f "$ROOT_DIR/runtime/macos-arm64/libpdfium.dylib" ]]; then
    PDFIUM_SRC="$ROOT_DIR/runtime/macos-arm64/libpdfium.dylib"
  fi
fi

if [[ -n "$PDFIUM_SRC" && -f "$PDFIUM_SRC" ]]; then
  echo "==> Embedding libpdfium.dylib into $APP_BUNDLE/Contents/Frameworks/..."
  mkdir -p "$APP_BUNDLE/Contents/Frameworks"
  cp -f "$PDFIUM_SRC" "$APP_BUNDLE/Contents/Frameworks/libpdfium.dylib"
  if [[ -n "$SIGN_ID" ]]; then
    codesign --force --sign "$SIGN_ID" "$APP_BUNDLE/Contents/Frameworks/libpdfium.dylib"
    codesign --force --deep --sign "$SIGN_ID" "$APP_BUNDLE"
  fi
else
  echo "NOTE: libpdfium.dylib not found (PDF rendering will look in ~/Library/Application Support/MaaiReader/bin/libpdfium.dylib)."
fi

if [[ "$MAKE_DMG" -eq 1 ]]; then
  DMG_OUT="$APP_DIR/.nsh/out/Maai-macos-$ARCH.dmg"
  echo "==> Creating DMG at $DMG_OUT..."
  rm -f "$DMG_OUT"
  hdiutil create -volname "Maai" -srcfolder "$APP_BUNDLE" -ov -format UDZO "$DMG_OUT"
fi

echo "==> Done: $APP_BUNDLE"
if [[ "$RUN_AFTER" -eq 1 ]]; then
  open "$APP_BUNDLE"
fi
