# Youhaness for Windows

Tauri runs the local core in the background and opens its web UI after the loopback health check. Closing the window keeps the app in the tray. The tray also controls launch at sign-in and app updates. The log is `~/.youhaness/desktop.log` unless `YOUHANESS_DATA_DIR` is set.

For desktop development, install Node 22+, the Windows Rust toolchain, and the Tauri prerequisites. From the repository root, run `npm run dev -w @youhaness/desktop`. In this configuration the desktop can use Node on PATH.

Run `bash apps/desktop/release.sh` to build the Windows NSIS installer. The script verifies the pinned Windows Node executable on downloads and cache hits and bundles its license. It writes `Youhaness-setup-<version>.exe` and the SHA-256 manifest `latest.json` under `apps/desktop/dist/release` by default. Pass a directory to change the output location. To prepare just the runtime, pass `--prepare-node`. Linux cross-builds use `cargo-xwin`.

The desktop checks the latest `latest.json` from GitHub Releases. The release manifest refers to the asset under tag `v<version>`.

The installed program is `Youhaness.exe`. The installer and Windows notification identity keep the existing product name and application identifier. On startup, an enabled start-at-sign-in entry is refreshed with the installed executable path.
