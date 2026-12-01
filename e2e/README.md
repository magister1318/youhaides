# Browser checks

Playwright scripts used to review ADE against a local hub with a mock PC. They are review
tools rather than a pass/fail suite: each prints what it saw and saves screenshots to `shots/`.

## Setup

```sh
npm run build -w @ade/web            # wrangler dev serves apps/web/dist
cd apps/hub && npx wrangler dev --port 8787     # needs .dev.vars with SETUP_CODE
ADE_DATA_DIR=/tmp/ade-pc1 npx tsx packages/runner/src/main.ts --mock --hub http://127.0.0.1:8787 --name TESTPC
node e2e/setup.cjs                   # first run: sets the hub password, pairs the PC, saves state.json
node e2e/seed.cjs && node e2e/seed2.cjs         # sample project, threads and files
```

`photo-big.jpg` (over 4 MB) and `photo-mid.jpg` are not in the repository; put any large photos
there for `race.cjs` and `offline.cjs`.

## Scripts

| Script | What it checks |
|---|---|
| `mobile.cjs <w> <h> <tag>` | Phone tour of every sheet and menu; pipe through `fmt.py` |
| `chk.cjs` | Small touch targets and chat thumbnails |
| `pinch.cjs` | Pinch zoom and the back button in the image viewer |
| `race.cjs` | An image sent from one device shows on another |
| `offline.cjs send\|after` | Attaching while the PC is off, delivery after it starts |
| `approve.cjs` | Approval card flow |
| `hist2.cjs`, `search.cjs` | Older-message paging, search, usage screen |
| `feat1.cjs` … `feat6.cjs` | Saved prompts, status board, queue, pin and archive, gallery, markup, move, settings, backup |
| `tour.cjs <w> <h> <tag> [mobile]` | Every screen at one window size, with overflow checks; `sheet.py <tag> <n>` joins the shots into contact sheets to read through. Run it at 390x844 mobile, 820x640, 1000x700 and 1440x900 |
| `totp.cjs` | Two-step sign-in against an independent side: ZXing decodes the on-screen QR and Python computes the codes (`pip install zxing-cpp pillow`) |
| `office.cjs` | Word, PowerPoint and Excel previews of files written by LibreOffice, python-pptx and openpyxl (`office/`) |
| `st.cjs`, `snap.cjs` | Settings storage text, a plain screenshot |

The message list is virtualized, so scripts read what is on screen and scroll rather than
counting DOM text.

Checks that only compare ADE with itself do not show that another program accepts what ADE
produces. Anything that follows an outside format (authenticator keys, Office files, push)
needs a check against an independent implementation, as `totp.cjs` and `office.cjs` do.
