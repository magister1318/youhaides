# Local end-to-end checks

Run `npm run build -w @youhaness/web` and then `node e2e/stage0-local.cjs` from the repository root. The check starts the mock Codex app-server with a temporary data directory and an available loopback port. It exercises coordinator delegation to three concurrent threads, a mid-turn steer, an approval, and a thread's always-allow setting.

Screenshots are optional. Set `YOUHANESS_E2E_SHOTS` to an output directory and run with Playwright available on the Node module path. If needed, set `YOUHANESS_E2E_BROWSER` to a Chromium executable. The script captures 1440×900 and 390×844 views.

`node e2e/office.cjs` uses the same local mock setup with Playwright to check Word, PowerPoint, and Excel previews. The fixture documents are in `e2e/office/`.
