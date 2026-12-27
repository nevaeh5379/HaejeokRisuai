#!/usr/bin/env bash

if [[ ! "$BUILD_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "Invalid build number: $BUILD_NUMBER" >&2
  exit 2
fi

if [[ -n "${STABLE_TAG:-}" ]]; then
  if [[ ! "$STABLE_TAG" =~ ^v[0-9]{2}\.([1-9]|1[0-2])\.[1-9][0-9]*$ ]]; then
    echo "Invalid stable tag: $STABLE_TAG" >&2
    exit 2
  fi
  PACKAGE_NAME=haejeok-risuai
  OTHER_PACKAGE=haejeok-risuai-git
  PACKAGE_VERSION="${STABLE_TAG#v}"
  ARCH_PKGVER="$PACKAGE_VERSION"
else
  PACKAGE_NAME=haejeok-risuai-git
  OTHER_PACKAGE=haejeok-risuai
  PACKAGE_VERSION="0.0.$BUILD_NUMBER"
  ARCH_PKGVER="r${BUILD_NUMBER}.g$(git rev-parse --short=7 HEAD)"
fi
export PACKAGE_NAME OTHER_PACKAGE PACKAGE_VERSION ARCH_PKGVER
