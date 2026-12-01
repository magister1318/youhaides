# ADE desktop

A small Tauri app: the hub (https://ade.aiytn.net) in a window, this PC's runner in the
background, and a tray icon. Closing the window keeps it running in the tray, so the hub can
reach this PC's Codex. The tray menu can start it at sign-in.

- The installer includes the runner (`packages/runner`) and a pinned Windows x64 Node
  runtime. Node does not need to be installed separately. System Node is used only when
  the bundled runtime is missing. The connection screen and PC diagnostics show the source
  and executable path. Codex still needs to be installed and signed in on the PC.
- First run shows a code; type it into ADE's PC window ("PC 추가"). The token is kept in
  `~/.ade/runner.json`, shared with `npm run runner`.
- `ADE_HUB` overrides the hub address.

Windows releases are cross-built on Linux in the cloud container with `./release.sh`
(Rust, cargo-xwin, NSIS, lld, LLVM and clang required). There is no GitHub Actions release.
The script downloads `node.exe` from nodejs.org, checks the committed SHA-256 in
`node-runtime.json` on both downloads and cache hits, and bundles its license too.
The pin follows the supported Node 22 LTS line; see the
[official checksums](https://nodejs.org/en/blog/release/v22.23.5#shasums).
The binary and `.cache/` stay out of Git. Update the version and checksum together when
upgrading Node. A checksum mismatch stops the build; remove the bad cache before retrying.

`./release.sh --prepare-node` only prepares resources, without building or publishing.
Then `npm run build --workspace @ade/desktop` builds locally (needs Rust and build-time
Node/npm). Non-Windows development uses system Node. The existing installer update flow
replaces all resources, including Node. Code signing remains on hold.
