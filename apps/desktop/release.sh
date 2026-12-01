#!/usr/bin/env bash
# Builds the Windows installer here (Linux, cross-compiled) and publishes it on aiytn.net,
# where the desktop app looks for updates (download/latest.json).
# Needs: nsis lld llvm clang, rustup target x86_64-pc-windows-msvc, cargo-xwin, CLOUDFLARE_API_TOKEN.
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p "require('./src-tauri/tauri.conf.json').version")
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
npm run bundle:runner
npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
exe="src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/ADE_${version}_x64-setup.exe"
out=../site/public/download
mkdir -p "$out"
cp "$exe" "$out/ADE-setup-${version}.exe"
cp "$exe" "$out/ADE-setup.exe"
sha=$(sha256sum "$exe" | cut -d' ' -f1)
printf '{"version":"%s","url":"https://aiytn.net/download/ADE-setup-%s.exe","sha256":"%s"}\n' "$version" "$version" "$sha" > "$out/latest.json"
export CLOUDFLARE_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID:-$(curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" https://api.cloudflare.com/client/v4/accounts | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).result[0].id))")}
(cd ../site && npx wrangler deploy)
echo "Published ADE ${version}"
