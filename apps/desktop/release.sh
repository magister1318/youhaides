#!/usr/bin/env bash
# Builds a Windows NSIS installer and its update manifest for GitHub Releases.
# Linux builds need NSIS, LLVM and cargo-xwin; Windows builds use the native Rust toolchain.
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p "require('./src-tauri/tauri.conf.json').version")
binary=$(node -p "require('./src-tauri/tauri.conf.json').mainBinaryName")
# Pinned, maintained Node 22 LTS; SHA-256 from the official release SHASUMS256.txt.
node_version=$(node -p "require('./node-runtime.json').version")
node_sha=$(node -p "require('./node-runtime.json').winX64Sha256")
node_cache=".cache/node-v${node_version}-win-x64"
mkdir -p "$node_cache" src-tauri/resources/node
verify_node() { printf '%s  %s\n' "$node_sha" "$1" | sha256sum --check --status; }
if [[ ! -f "$node_cache/node.exe" ]]; then
  part="$node_cache/node.exe.part"
  trap 'rm -f "$part"' EXIT
  curl --fail --location --retry 3 --proto '=https' --tlsv1.2 "https://nodejs.org/dist/v${node_version}/win-x64/node.exe" -o "$part"
  if ! verify_node "$part"; then
    echo "Node SHA-256 mismatch; build stopped" >&2
    exit 1
  fi
  mv "$part" "$node_cache/node.exe"
  trap - EXIT
fi
# Always verify the cache too. Never bundle an unchecked or corrupt cached binary.
if ! verify_node "$node_cache/node.exe"; then
  echo "Cached Node SHA-256 mismatch; build stopped" >&2
  exit 1
fi
if [[ ! -s "$node_cache/LICENSE" ]]; then
  curl --fail --location --retry 3 --proto '=https' --tlsv1.2 "https://raw.githubusercontent.com/nodejs/node/v${node_version}/LICENSE" -o "$node_cache/LICENSE.part"
  mv "$node_cache/LICENSE.part" "$node_cache/LICENSE"
fi
cp "$node_cache/node.exe" "$node_cache/LICENSE" src-tauri/resources/node/
if [[ "${1:-}" == "--prepare-node" ]]; then exit 0; fi
npm run bundle:core -- --windows
npm run bundle:web
CARGO_ENCODED_RUSTFLAGS=$(node build-paths.mjs)
export CARGO_ENCODED_RUSTFLAGS
target_triple=x86_64-pc-windows-msvc
if [[ "$(uname -s)" == Linux ]]; then
  npx tauri build --runner cargo-xwin --target "$target_triple" --bundles nsis
else
  npx tauri build --target "$target_triple" --bundles nsis
fi
test -f "src-tauri/target/$target_triple/release/$binary.exe"
node build-paths.mjs "src-tauri/target/$target_triple/release/$binary.exe"
exe="src-tauri/target/$target_triple/release/bundle/nsis/Youhaness_${version}_x64-setup.exe"
out="${1:-dist/release}"
mkdir -p "$out"
asset="Youhaness-setup-${version}.exe"
cp "$exe" "$out/$asset"
# Hash stdin: on Windows sha256sum escapes paths with backslashes and prefixes the hash with "\".
sha=$(sha256sum < "$out/$asset" | cut -d' ' -f1)
printf '%s  %s\n' "$sha" "$asset" > "$out/$asset.sha256"
printf '{"version":"%s","url":"https://github.com/magister1318/youhaides/releases/download/v%s/%s","sha256":"%s"}\n' "$version" "$version" "$asset" "$sha" > "$out/latest.json"
echo "Release files: $out"
