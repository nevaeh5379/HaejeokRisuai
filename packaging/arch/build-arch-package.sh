#!/usr/bin/env bash
set -euo pipefail

# Build an Arch Linux binary package (.pkg.tar.zst) inside an Arch container.
# Usage: ./packaging/arch/build-arch-package.sh [build-number] [pkgrel]

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"

BUILD_NUMBER="${1:-$(git -C "$REPO_ROOT" rev-list --count HEAD)}"
PKGREL="${2:-1}"
SHORT_SHA="$(git -C "$REPO_ROOT" rev-parse --short=7 HEAD)"
ARCH_PKGVER="r${BUILD_NUMBER}.g${SHORT_SHA}"

if [[ ! "$BUILD_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "Invalid build number: $BUILD_NUMBER" >&2
  exit 2
fi

if [[ ! "$PKGREL" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid pkgrel: $PKGREL" >&2
  exit 2
fi

HOST_ARCH="$(uname -m)"
case "$HOST_ARCH" in
  x86_64|amd64)
    TARGET_ARCH="x86_64"
    CONTAINER_IMAGE="${ARCH_CONTAINER_IMAGE:-archlinux:base-devel}"
    ;;
  aarch64|arm64)
    TARGET_ARCH="aarch64"
    CONTAINER_IMAGE="${ARCH_CONTAINER_IMAGE:-menci/archlinuxarm:base-devel}"
    ;;
  *)
    echo "Unsupported host architecture: $HOST_ARCH" >&2
    exit 1
    ;;
esac

if command -v docker >/dev/null 2>&1; then
  CONTAINER_CMD="docker"
elif command -v podman >/dev/null 2>&1; then
  CONTAINER_CMD="podman"
else
  echo "Neither docker nor podman was found in PATH" >&2
  exit 1
fi

OUTPUT_DIR="$REPO_ROOT/dist-arch/$TARGET_ARCH"
CACHE_DIR="${ARCH_BUILD_CACHE_DIR:-$REPO_ROOT/.arch-build-cache/$TARGET_ARCH}"
mkdir -p "$OUTPUT_DIR" "$CACHE_DIR/cargo" "$CACHE_DIR/pnpm"

PREBUILT_DIST_ARGS=()
if [ -n "${HAEJEOK_PREBUILT_DIST_DIR:-}" ]; then
  if [ ! -d "$HAEJEOK_PREBUILT_DIST_DIR" ]; then
    echo "Pre-built frontend dist directory not found: $HAEJEOK_PREBUILT_DIST_DIR" >&2
    exit 1
  fi
  PREBUILT_DIST_ARGS=(
    -v "$HAEJEOK_PREBUILT_DIST_DIR:/prebuilt-dist:ro"
    -e "HAEJEOK_PREBUILT_DIST=/prebuilt-dist"
  )
fi

echo "Building haejeok-risuai-git ${ARCH_PKGVER}-${PKGREL} for ${TARGET_ARCH} using ${CONTAINER_IMAGE}"

"$CONTAINER_CMD" run --rm \
  -v "$REPO_ROOT:/workspace:ro" \
  -v "$OUTPUT_DIR:/output" \
  -v "$CACHE_DIR/cargo:/cache/cargo" \
  -v "$CACHE_DIR/pnpm:/cache/pnpm" \
  "${PREBUILT_DIST_ARGS[@]}" \
  -e HAEJEOK_BUILD_NUMBER="$BUILD_NUMBER" \
  -e ARCH_PKGVER="$ARCH_PKGVER" \
  -e ARCH_PKGREL="$PKGREL" \
  -e VITE_RISU_LEGAL_CONFIGURED="${VITE_RISU_LEGAL_CONFIGURED:-}" \
  "$CONTAINER_IMAGE" \
  bash -euo pipefail -c '
    if ! grep -qE "^[[:space:]]*DisableSandbox\b" /etc/pacman.conf; then
      sed -i "/^\[options\]/a DisableSandbox" /etc/pacman.conf
    fi
    pacman-key --init || true
    pacman -Syu --noconfirm --needed \
      cairo \
      desktop-file-utils \
      gdk-pixbuf2 \
      git \
      glib2 \
      gtk3 \
      hicolor-icon-theme \
      libayatana-appindicator \
      librsvg \
      libsoup3 \
      nodejs \
      npm \
      openssl \
      pango \
      patchelf \
      rust \
      webkit2gtk-4.1 \
      xdotool \
      zstd

    if [ -n "${HAEJEOK_PREBUILT_DIST:-}" ]; then
      TAURI_CLI_VERSION="$(node -p "JSON.parse(require(\"node:fs\").readFileSync(\"/workspace/package.json\", \"utf8\")).devDependencies[\"@tauri-apps/cli\"]")"
      npm install -g --no-audit --no-fund "@tauri-apps/cli@${TAURI_CLI_VERSION}"
    else
      PNPM_VERSION="$(node -p "JSON.parse(require(\"node:fs\").readFileSync(\"/workspace/package.json\", \"utf8\")).packageManager.split(\"@\")[1]")"
      npm install -g "pnpm@${PNPM_VERSION}"
    fi

    if ! id -u builder >/dev/null 2>&1; then
      useradd -m -s /bin/bash builder
    fi

    BUILD_DIR="/tmp/arch-pkg-build"
    rm -rf "$BUILD_DIR"
    mkdir -p "$BUILD_DIR"
    cp /workspace/packaging/arch/PKGBUILD "$BUILD_DIR/PKGBUILD"

    sed -i "s/^pkgver=.*/pkgver=${ARCH_PKGVER}/" "$BUILD_DIR/PKGBUILD"
    sed -i "s/^pkgrel=.*/pkgrel=${ARCH_PKGREL}/" "$BUILD_DIR/PKGBUILD"

    chown -R builder:builder "$BUILD_DIR" /cache/cargo /cache/pnpm

    su - builder -c "
      set -euo pipefail
      export HAEJEOK_RISUAI_SOURCE_DIR=/workspace
      export HAEJEOK_BUILD_NUMBER=${HAEJEOK_BUILD_NUMBER}
      export HAEJEOK_PREBUILT_DIST=${HAEJEOK_PREBUILT_DIST:-}
      export VITE_RISU_LEGAL_CONFIGURED=${VITE_RISU_LEGAL_CONFIGURED}
      export CARGO_HOME=/cache/cargo
      export PNPM_HOME=/cache/pnpm
      export npm_config_store_dir=/cache/pnpm/store
      export PKGEXT=.pkg.tar.zst
      cd \"${BUILD_DIR}\"
      makepkg --noconfirm --nodeps
    "

    find "$BUILD_DIR" -maxdepth 1 -type f -name "*.pkg.tar.zst" -exec cp -v {} /output/ \;
  '

echo "Arch Linux package built in $OUTPUT_DIR:"
ls -lh "$OUTPUT_DIR"/*.pkg.tar.zst
