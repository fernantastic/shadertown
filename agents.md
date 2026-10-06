
the branch online is the one we deploy to production, manually.

the branch testing is where sometimes we make changes to test. we can deploy to testing.restofus-tool.pages.dev from here, with a script.


don't commit or push unless asked for

don't add comments

don't build and test unless asked for

always build before deploying

do not use computer use or playwright unless specifically asked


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


## Collaborative code scrubber regression test

Use the two-browser Playwright test when changing collaboration, Monaco editor
events, shader recompilation, or the code scrubber. The test opens one shared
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
