
the branch online is the one we deploy to production, manually.

the branch testing is where sometimes we make changes to test. we can deploy to testing.restofus-tool.pages.dev from here, with a script.


When promoting all of `testing` to `online`, fast-forward `online` if possible. If a merge commit is needed, fast-forward `testing` to that commit afterward so both branches share the same starting point for the next release.

never deploy, commit, or push without direct instruction

don't add comments

don't add text unless explicitly asked

never update /docs unless explicitly asked

don't build and test unless asked for

always build before deploying

do not use computer use or playwright unless specifically asked

Use the Mac runner for showcase demo exports. Never use Cloudflare Browser Run for showcase exports, smoke tests, or playback verification. Use local Playwright for browser smoke tests when requested.


CSS instructions

- Keep application CSS in `src/page/css/`. Do not add application styles to `src/shaderlibrary/style.css` or other library/vendor stylesheets.
- Before adding CSS, check whether the existing HTML elements and classes already provide the needed layout and styling. Prefer normal semantic HTML elements and the existing shared styles over adding new selectors.
- Put design tokens, fonts, colors, spacing, sizing variables, and other global values in `src/page/css/variables.css`.
- Put page-level structure and geometry in `src/page/css/layout.css`: shells, columns, rows, panels, positioning, sizing, flex/grid relationships, overflow, and responsive layout.
- Put reusable native-element defaults in `src/page/css/elements.css`: body and text defaults, headings, links, buttons, inputs, selects, textareas, labels, forms, tables, and other shared HTML element styling. Only add to this file when the rule is genuinely shared across the application.
- Put feature-specific or reusable UI styling in `src/page/css/components.css`: named components, controls, menus, timelines, editors, panels, overlays, and their states. Keep selectors scoped to the component and follow the existing naming patterns.
- Keep icon definitions and icon-specific rules in `src/page/css/icons.css`. Do not place general UI styling there.
- Use existing variables for colors, typography, spacing, borders, radii, and dimensions. Do not introduce one-off values when an existing token or normal element style is sufficient.
- Do not create a new stylesheet for a local fix. If a rule is truly necessary, place it in the one existing file whose responsibility matches it; use a component rule as the last resort before changing shared element defaults.
- Add to `elements.css` only when a behavior or visual rule must apply to a normal HTML element throughout the application. Prefer a component class when the rule belongs to one feature.
- Avoid inline styles and page-specific style blocks. Prefer existing classes, attributes, semantic elements, and state classes already used by the application.
- When a new style is unavoidable, first reuse or extend an existing class and keep the change minimal so the established visual language remains consistent.


## Sketch ZIP exports

Use the same packaging path for single and bulk exports. Follow this archive
layout for new sketch exporters and changes to existing ones.

```text
index.html
README.txt
export-warnings.txt                  (when applicable)
js/
  player.js
  decoders.js
css/
  viewer.css
  icons/
assets/                              (shared texture library files)
shaders/
  <sketch-title>-<sketch-id>/
    index.html
    shader.frag
    tweaks.json
    thumbnail.jpg                   (when available)
    credits.txt
    export-metadata.json            (when external URLs are bundled)
    assets/                         (external and inline sketch media)
    includes/
demos/
  <demo-title>-<demo-id>/
    index.html
    demo.json
    credits.txt
    thumbnail.jpg                   (when available)
    assets/                         (demo-level media)
    shaders/                        (the demo's own exported sketch folders)
```

- Keep the per-sketch player page in the sketch folder in every ZIP. Bulk
  exports use the root `index.html` as a gallery. Single exports use it as
  another copy of the sketch player page, with paths relative to the root.
  A bulk export filtered to one sketch still opens the gallery.
- Keep player pages readable and use a `<shader-player src="shader.frag">`
  element in the sketch folder. Build the canvas and controls in `player.js`.
  Keep the player reusable across ZIPs and read the `exportPlayer` section
  from the `tweaks.json` beside the shader. Both players use the shared sketch
  renderer. Package the standalone entry as `js/render-session.js` and include
  the runtime chunks it imports. Keep generated entry files readable and include
  the generated-code header.
- Share the runtime, decoders, styles, icons, and library textures at the ZIP
  root. Bundle external and inline media in the consuming sketch or demo's
  `assets/` directory. Resolve paths relative to the consuming file so
  exports play offline when served over HTTP.
- Keep original external URLs in each sketch's `export-metadata.json` for
  conversions. The exported uniform values point to bundled files. Keep
  attribution and the sketch's saved notes in that sketch's `credits.txt`.
- Use the shared selection popup for bulk export. Single exports open the
  popup with one row and start immediately. Hide the initiate button and
  keep the close-to-cancel flow available. In bulk, continue past individual
  failures, report them by sketch, and include the sketches that succeeded.
- List demos before sketches in the export dialog and bulk gallery. Use
  `<demo-player>` with the shared kiosk playback implementation and generated
  `js/demoplayer.js`. Keep each demo's original timeline if dependencies
  are missing, include the files available, and mark the demo Failed with
  the error count. Demo credits include its notes, sketch authors, and the
  combined asset credits. Keep the demo's own player page when the root
  `index.html` opens a single demo directly.


## Local browser testing

The authentication steps in this section apply only to the local development server backed by the local D1 database. The disposable user must be created in that same local D1 database and must not be created in, or used to authenticate against, a remote testing or production deployment. Keep Wrangler's local persistence directory consistent between database setup and the running Pages backend so they use the same local database.

For local Vite hot reload with the local D1 database, start the Pages backend
and Vite frontend in separate terminals:

```powershell
pnpm build
pnpm dev:backend
pnpm dev
```

The browser URL is `http://127.0.0.1:3001` when another Vite server is already
using port 5173; otherwise use the URL Vite prints. In another terminal,
create a disposable user and authenticate Playwright:

```powershell
$setup = node scripts/create-test-user.mjs 2>&1
$testUser = $setup[-1] | ConvertFrom-Json
$env:BASE_URL = 'http://127.0.0.1:3001'
$env:TEST_USERNAME = $testUser.username
$env:TEST_PASSWORD = $testUser.password
pnpm test:auth
```

## Local browser testing on macOS

Use this flow to open a sketch in Playwright with the local D1 database. It
does not use the testing or production database. Start the normal local server
in one terminal; it applies local migrations, builds the app, and starts Pages
on port 8788:

```sh
pnpm run dev:local
```

Leave it running and wait for Wrangler to report that the local server is
ready. If port 8788 is already in use, check whether the existing listener is
this local Pages server and reuse it when appropriate. Otherwise stop only the
server you started or choose an unused port by running the equivalent steps:

```sh
pnpm run db:migrate:local
pnpm run build
pnpm exec wrangler pages dev dist --port 8790
```

In another terminal, create a disposable account in the same local D1
database. Save the JSON output; it contains the generated password needed for
the browser login:

```sh
node scripts/create-test-user.mjs
```

Then use Playwright to log in and open the sketch. Replace the username,
password, and sketch ID with the values for this run. The saved browser state
is ignored by git:

```sh
TEST_USERNAME='e2e-test' \
TEST_PASSWORD='password-from-create-test-user' \
BASE_URL='http://127.0.0.1:8788' \
STORAGE_STATE='playwright/.auth/local-state.json' \
node scripts/playwright-auth.mjs
```

```sh
BASE_URL='http://127.0.0.1:8788' \
STORAGE_STATE='playwright/.auth/local-state.json' \
SKETCH_ID='d120d278-045b-4643-a56a-88bab894bce1' \
node --input-type=module -e '
import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE });
const page = await context.newPage();
await page.goto(`${process.env.BASE_URL}/sketch/${encodeURIComponent(process.env.SKETCH_ID)}`, { waitUntil: "networkidle" });
await page.locator("#canvas").waitFor({ state: "visible" });
console.log(JSON.stringify({ url: page.url(), title: await page.title(), canvasVisible: await page.locator("#canvas").isVisible() }, null, 2));
await browser.close();
'
```

If Playwright reports that its bundled Chromium is missing, use the installed
Google Chrome executable shown above. Keep the auth state in
`playwright/.auth/`; never commit credentials or browser state. Opening a
sketch is read-only; do not save edits unless the task explicitly requires it.

## Local browser testing with remote data

Use the same launcher as the VS Code/Zed task, `pnpm run dev:remote`. It builds
the assets and starts the Vite frontend with the local Worker configured for
the remote Rest of Us bindings. Prefer the `Develop: Remote Rest of Us DB + Hot
Reload` editor task or run the command from an interactive terminal in which
`wrangler login` is active. If Wrangler reports that it cannot establish a
remote proxy session, re-authenticate with `pnpm exec wrangler login` and
restart the task; do not add or request an API token for local interactive use.

Wait for both processes to start and use the Vite `Local` URL printed in its
terminal output (normally `http://127.0.0.1:3001`; if that port is occupied,
Vite selects another port). Open that local URL with `/browse` in the browser.
This is the local hot-reload app backed by the remote `restofus-f26` D1,
`shaderlibrary-assets` R2, and `restofus-tool-realtime` service. Treat it as
live shared data: avoid creating, editing, or deleting user content unless the
task explicitly requires it.

For Playwright browser access, use an existing `playwright/.auth/state.json`
only if it is valid for the remote app. To verify the local page with its
remote-backed session, run:

```powershell
pnpm exec node scripts/verify-local-remote.mjs
```

The script opens the testing site with that saved state, transfers its session
cookies to the local Vite origin, and checks that local `/browse` stays
authenticated. For direct Playwright navigation, use the printed local Vite
URL and the same storage state. Never commit credentials or the ignored
`playwright/.auth/` storage state. Do not provision a remote test user or run
mutating browser tests unless the task explicitly calls for it.

## Specialized regression: collaborative code scrubber

This is separate from typical browser feature testing. Do not run it as part of
a general request to build and test a feature in Playwright. Run it when explicitly
requested or when the task specifically concerns collaborative editor or scrubber
regressions. The test opens one shared
sketch in two independent browser contexts, opens the scrubber on the
`0.37` number in `vec3(0.37, ...)` in browser 1, then has browser 2 append an
invalid token. Browser 1 must show the resulting shader error while keeping
its scrubber open. The test also fails on uncaught browser errors, including
Monaco's recursive `deltaDecorations` error.

Run this against an isolated local Pages and realtime server. Collaborative
edits reach every connected user immediately, so do not point the test at the
production Party Shaders room. The test attempts to remove its invalid edit
during cleanup, but cleanup cannot be guaranteed if the process or machine is
interrupted.

From PowerShell, build the current code and start the local server in one
terminal:

```powershell
pnpm build
pnpm exec wrangler pages dev -c wrangler.jsonc -c realtime/wrangler.jsonc --port 8790
```

In a second terminal, create a disposable user in the local D1 database and
run the test against that server. The E2E test uses the same login for both
contexts unless separate `TEST_USERNAME_2` and `TEST_PASSWORD_2` values are
provided.

```powershell
$setup = node scripts/create-test-user.mjs 2>&1
$testUser = $setup[-1] | ConvertFrom-Json
$env:BASE_URL = 'http://127.0.0.1:8790'
$env:TEST_USERNAME = $testUser.username
$env:TEST_PASSWORD = $testUser.password
pnpm test:collaboration-scrubber
```

The command should print:

```text
collaboration scrubber remained open across a remote compile error
```

To test another sketch, set `SKETCH_ID` to its ID. The current test locates
`vec3 col = vec3(0.37, ...)`, so the selected sketch must contain that numeric
literal unless the test selector is updated too. `BASE_URL` may target another
isolated test deployment with disposable data and users; review its data scope
before running because this test edits the shared document.

If a test fails, check whether the UI setup reached the editor and opened the
scrubber before interpreting it as a product failure. Preserve the failure
output, confirm the invalid marker was removed, and restore the local realtime
test room to a clean state before rerunning if the failure interrupted cleanup.
