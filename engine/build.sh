#!/usr/bin/env bash
# Builds the "Whole laptop" service into desktop/engine. Needs Go and Python, and runs on any system.
set -euo pipefail
cd "$(dirname "$0")"

# The official sing-box release, unchanged. When you change the version, change its checksum too.
VERSION=1.14.10
ZIP_SHA256=d7511909646e200c4e37ca518755d9c111d890eb41db7314e88c92c5f8005a77

name="sing-box-$VERSION-windows-amd64"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 -o "$work/sing-box.zip" "https://github.com/SagerNet/sing-box/releases/download/v$VERSION/$name.zip"
actual=$(sha256sum "$work/sing-box.zip" | cut -d' ' -f1)
[[ "$actual" == "$ZIP_SHA256" ]] || { echo "sing-box.zip has checksum $actual, expected $ZIP_SHA256"; exit 1; }

out=../desktop/engine
rm -rf "$out" && mkdir -p "$out"
"$(command -v python3 || command -v python)" -m zipfile -e "$work/sing-box.zip" "$work"
cp "$work/$name/sing-box.exe" "$out/"
cp "$work/$name/LICENSE" "$out/sing-box-license.txt"
echo "sing-box $VERSION, unchanged. Source code: https://github.com/SagerNet/sing-box/tree/v$VERSION" > "$out/sing-box-source.txt"

hash=$(sha256sum "$out/sing-box.exe" | cut -d' ' -f1)
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.singBoxHash=$hash" -o "$out/node-connect-engine.exe" .
