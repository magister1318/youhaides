# Local end-to-end checks

Run `npm run build -w @youhaness/web` and then `node e2e/stage0-local.cjs` from the repository root. The check starts the mock Codex app-server with a temporary data directory, an available loopback port and a fresh access token. It checks three concurrent workers, steering, individual and always-allow approvals, and ZIP export and import. The mock disables GitHub access.

When Playwright is available on the Node module path, the script also checks onboarding, language changes, and the backup and notification screens. Set `YOUHANESS_E2E_SHOTS` to an output directory to capture the Korean screens at 1440×900 and 390×844 and the English and Japanese main screens at 1440×900. If needed, set `YOUHANESS_E2E_BROWSER` to a Chromium executable.

`node e2e/office.cjs` uses the same local mock setup with Playwright to check Word, PowerPoint, and Excel previews. The fixture documents are in `e2e/office/`.

For phone connection, build the local and remote web apps, install Chromium with `npx playwright install chromium`, and run `node --import tsx e2e/stage2-phone.mjs`. This runs a loopback GitHub mock and checks both the WebRTC direct connection and the Data connection through the signal repository. `YOUHANESS_S2_SHOTS` saves the phone and PC wizard screenshots in light and dark. The QR in those screenshots uses fixture credentials.

`node e2e/reading-position.cjs` checks at 390×844 that the message being read moves at most 4 px when a row above it grows and when older messages load above it. `node e2e/result-seen.cjs` checks that a finished thread's result counts as seen only after the thread is opened and the result is shown. Both use the same local mock setup and need the web build.
