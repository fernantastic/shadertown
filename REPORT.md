# Rest of Us Tool: Engineering Quality Review

Review date: 2026-09-17

## Executive summary

The project has a capable feature set and several good implementation choices: TypeScript strict mode is enabled for the browser code, SQL values are parameterized, DOM text is usually inserted with `textContent`, session tokens are random and stored as hashes, WebGL resources are explicitly released in many hot-reload paths, image upload formats and nominal sizes are constrained, and the collaboration service uses a Durable Object to serialize each room.

It is not yet production-hardened. The highest risks are authorization in collaborative rooms, recoverability of unsaved shader edits, asynchronous editor races, unbounded collaboration/storage growth, and weak operational safety around authentication and database migrations. The current tests do not cover any of those paths.

### Overall assessment

| Area | Assessment | Main reason |
| --- | --- | --- |
| Security | High risk | Invite-room membership is not enforced; no login throttling; seeded accounts; missing security headers; vulnerable transitive dependency |
| Data integrity | High risk | Emergency shader recovery is incomplete; several database rewrites are not atomic; collaboration state can outlive room archival |
| Stability | Medium-high risk | Async launch races, partial initialization leaks, weak network cancellation/error handling, no WebGL context recovery |
| Performance | Medium-high risk | Full GUI render at 60 Hz, full Yjs document persistence, unlimited revisions/lists, 3.73 MB existing JS output |
| Maintainability | Medium-high risk | Several 2,000+ line modules, duplicated and dead UI code, generated artifacts committed as production sketches, backend excluded from typecheck |
| UX/accessibility | High risk for accessibility | Zoom is disabled, focus outlines are broadly removed, global touch/selection restrictions, weak dialog semantics |
| Testing/operations | High risk | One small automated unit suite, no API/auth/collaboration tests, no CI quality gate, backup restoration is untested |

## Scope and method

Reviewed:

- Cloudflare Pages API in `functions/api/[[path]].ts`
- Durable Object collaboration service in `realtime/src/index.ts`
- Authentication, D1 schema, and all migrations
- Browser application, editor, WebGL renderer, capture/export, and collaboration client
- HTML/CSS and accessibility-relevant behavior
- Vite/Wrangler configuration, scripts, dependencies, repository hygiene, and existing build output
- Test coverage and deployment/backup workflow

Evidence gathered:

- `pnpm typecheck`: passed, but it only covers `src` and `vite.config.ts`; it does not cover `functions` or `realtime`
- `pnpm audit --prod --audit-level low`: failed with 18 DOMPurify advisories, 14 moderate and 4 low, through `monaco-editor`; installed DOMPurify is 3.2.7
- `pnpm outdated --format json`: direct updates are available for Monaco, Mediabunny, Three, Vite, Wrangler, TypeScript, and type packages
- Existing `dist` inspection, without rebuilding: about 4.95 MB total, 3.73 MB JavaScript; the largest JS chunk is about 2.02 MB and the next is about 455 KB
- Repository inventory: about 38,763 measured lines across 137 source/configuration files in the reviewed extensions; by physical file length, the largest first-party modules are `Main.ts` (2,865 lines), `ShaderCanvas.ts` (2,750), and `CodePanel.ts` (2,597)

No deployment was performed. No full build or end-to-end suite was run. The existing `dist` directory was inspected as evidence and may not exactly match the current source.

## Priority findings

### P0: Invite-room access control is bypassable

Evidence:

- `functions/api/[[path]].ts:143-148` grants read access to every authenticated user whenever `editable_by = 'everyone'`.
- `functions/api/[[path]].ts:551-569` returns every active collaborative room to every authenticated user, including room/sketch identifiers.
- `functions/api/[[path]].ts:651-661` authorizes a WebSocket with `canRead`, not room membership.
- `functions/api/[[path]].ts:616-628` verifies an invite token only when adding a membership row, but that row is not required for reading or editing.

Impact:

Any authenticated user can enumerate invite rooms and connect to/edit them without possessing an invite. The invite token is effectively optional. Because Yjs accepts document updates from every connected socket, this permits unauthorized code changes and denial of service.

Required change:

- Define separate `canReadSketch`, `canJoinRoom`, `canConnectRoom`, `canEditRoom`, and `canManageRoom` policies.
- For invite rooms, require owner/admin or an active `multiuser_room_members` row before returning room details, loading the sketch, or upgrading the socket.
- Do not return private invite rooms in the global room list. Return only memberships plus rooms the user owns/manages. If public discoverability is intended, model it as an explicit separate field.
- For section rooms, require matching section membership or admin status.
- Add integration tests proving that a second user cannot list, load, connect to, or mutate a room before joining, and can do so after a valid join.

### P0: Production migrations create fixed, publicly documented account records

Evidence:

- `migrations/0001_initial.sql:43-49` creates professor and student users with fixed usernames, salts, and password hashes.
- `migrations/0002_cloudflare_pbkdf2_limit.sql` writes the same hashes again rather than rotating or disabling the accounts.
- `README.md` asks the operator to replace hashes, but deployment does not enforce that step.

Impact:

If any seeded password is guessable, reused from development, or recoverable offline, every environment created from these migrations has known accounts, including an administrator. A runbook warning is not a security boundary.

Required change:

- Remove users and credentials from schema migrations.
- Bootstrap the first administrator through a one-time, expiring secret or an authenticated administrative command.
- Add a migration/startup check that rejects known seed hashes in non-local environments.
- Rotate all currently deployed seeded accounts and invalidate all sessions after remediation.

### P1: Emergency recovery silently loses shader edits

Evidence:

- `src/shaderlibrary/Main.ts:1207-1210` and `1256-1264` store both `shader` and `tweaks` in local storage before remote save.
- `src/shaderlibrary/Main.ts:570-577` parses the emergency object but applies only `saved.tweaks`; `saved.shader` is ignored.

Impact:

The mechanism presented by the implementation as last-resort recovery does not recover the most important payload. After a failed save/reload, users can lose shader code while believing it was preserved.

Required change:

- Restore both shader and tweaks, only when the emergency revision differs from the server revision.
- Show an explicit recovery choice with timestamp/server-versus-local information instead of silently applying one half.
- Remove the emergency record only after a confirmed server save of the exact content hash.
- Add tests for failed autosave, failed manual save, reload, discard, and successful recovery.

### P1: Async sketch launches can finish out of order

Evidence:

- `src/shaderlibrary/Main.ts:1553-1678` tears down current state and then awaits thumbnail lookup, constructor loading, tweak loading, and deferred animation-frame work without a launch generation or cancellation token.
- `src/shaderlibrary/Main.ts:632-670` separately awaits sketch loading and WebSocket connection before calling `launch`.
- Multiple navigation and click handlers call these functions without serializing them.

Impact:

Rapid navigation or a slow network can allow launch A to resume after launch B and overwrite global `activeExperiment`, `runtimeSketch`, collaboration, history, and UI state. This can display one sketch while saving to another, leak a WebSocket/client, or destroy the newly active experiment.

Required change:

- Introduce a monotonically increasing navigation/launch generation and check it after every await.
- Abort obsolete HTTP work with `AbortController` and destroy obsolete collaboration clients immediately.
- Construct new state off to the side and commit it atomically only if it is still current.
- Disable or debounce relevant navigation controls while the final state transition is committing.
- Add a deterministic test with delayed A and fast B responses.

### P1: Archived collaborative rooms remain live and can resurrect stale edits

Evidence:

- `functions/api/[[path]].ts:444-465` snapshots and archives a room when `editableBy` changes to `only_me`, but does not disconnect sockets or clear/reset Durable Object state.
- `realtime/src/index.ts:208-219` has a close path that disconnects sockets and deletes storage, but the archival path does not use it.
- `realtime/src/index.ts:98-104` accepts an already initialized `roomId` without reloading the database revision.

Impact:

Existing clients can keep editing after the owner makes the sketch private. Those edits stop reaching D1 while archived, but remain in Durable Object storage. Re-enabling collaboration can expose the stale post-archive document rather than the intended current D1 revision.

Required change:

- Add an explicit archive/reset command that snapshots, closes every socket, and clears/reseeds Durable Object storage.
- Make every socket connection and privileged internal action verify current room status.
- Define a version/epoch on the room row and Durable Object state so old instances cannot rejoin a new room epoch.
- Make the D1 transition and Durable Object transition retryable and observable.

### P1: Collaboration bypasses content limits and can grow without bound

Evidence:

- Normal revisions limit shader text to 500,000 characters and tweaks to 1,000,000 characters in `functions/api/[[path]].ts:212-219` and `235-243`.
- The Durable Object accepts each binary message up to 2,000,000 bytes in `realtime/src/index.ts:245-270`, but applies unlimited messages to the Yjs document.
- `realtime/src/index.ts:161-174` serializes and writes the entire Yjs state after edits.
- `realtime/src/index.ts:176-206` and `293-335` snapshot shader/tweaks to D1 without the normal size or JSON validation.

Impact:

An authorized or authorization-bypassing client can inflate the Yjs document, Durable Object storage, CPU use, broadcast traffic, and D1 revisions. Repeated small operations bypass the per-message cap. Yjs history/tombstones can make the encoded document much larger than visible text.

Required change:

- Enforce visible shader/tweaks limits and a maximum encoded Yjs state before accepting/persisting updates.
- Enforce valid JSON and schema limits for collaborative tweaks.
- Add per-user/per-room message rate, connection, and update budgets.
- Persist incremental updates with bounded compaction instead of writing the full document every second.
- Reject/close abusive clients with stable error codes and record metrics.

### P1: Login has no brute-force or resource-exhaustion protection

Evidence:

- `functions/api/[[path]].ts:264-294` performs PBKDF2 for every login, including unknown users, with no rate limit, lockout, challenge, or Cloudflare Turnstile/rate-limiting rule visible in the repository.
- Password hashing uses PBKDF2-SHA256 with 100,000 iterations at `functions/api/[[path]].ts:82-90`.

Impact:

Attackers can perform password guessing and deliberately consume Worker CPU. The fixed seed usernames make targeting easier. The PBKDF setting is also below current general-purpose guidance, though a Workers-compatible benchmark is needed before choosing the replacement.

Required change:

- Apply Cloudflare edge rate limiting by IP and normalized username, plus exponential account backoff.
- Log aggregate failed attempts without logging passwords or session tokens.
- Benchmark a supported password KDF and migrate hashes on successful login using versioned hash metadata.
- Add session management: per-user session cap, revoke-all, rotation on sensitive account changes, and optional idle expiry.

### P1: Full revision retention will exhaust D1 storage and slow core queries

Evidence:

- Autosave checks run every 30 seconds in `src/shaderlibrary/Main.ts:2773-2777` and create a full shader/tweaks revision for each changed state.
- Every revision can hold about 1.5 MB of text plus a revision thumbnail up to 100 KB.
- `functions/api/[[path]].ts:535-542` returns the complete revision history with no pagination.
- No migration, scheduled job, or API applies retention or quotas.

Impact:

A continuously edited maximum-size sketch can add roughly 3.2 MB per minute before database overhead. Ordinary use will be lower, but the model is still unbounded by user, sketch, age, or total bytes. Revision list latency and client DOM size also grow indefinitely.

Required change:

- Set explicit per-user, per-sketch, and global quotas.
- Retain manual revisions; coalesce or expire autosaves by a documented policy.
- Paginate revisions and sketch lists with stable cursors.
- Store large blobs/thumbnails in R2 and keep D1 metadata/content hashes where appropriate.
- Expose storage usage and pruning metrics to administrators.

### P1: Admin category/class rewrites are non-atomic and partially destructive

Evidence:

- `functions/api/[[path]].ts:684-693` clears references, deletes all classes, then reinserts rows one at a time.
- `functions/api/[[path]].ts:701-717` clears removed categories, deletes the order table, then reinserts rows one at a time.
- The operations do not use a single D1 batch/transaction.

Impact:

Any failure or concurrent request can leave an empty/partial ordering and permanently clear user/sketch classifications. Two administrators saving concurrently can interleave deletes and inserts.

Required change:

- Validate item count and length, then execute the complete rewrite atomically.
- Prefer stable IDs and update positions instead of using names as identity.
- Use optimistic concurrency/versioning for admin configuration.
- Avoid clearing sketch/user values until the replacement configuration commits successfully.

### P1: Exported HTML permits script breakout from shader/tweak content

Evidence:

- `src/exportHtml.ts:21-34` embeds `JSON.stringify(fragment)` and `JSON.stringify(tweaks)` directly inside a `<script>` element.
- JSON string escaping does not escape the HTML parser sequence `</script>`.

Impact:

A shader comment or tweak string containing a closing script tag can inject arbitrary HTML/JavaScript into an exported sketch. This is especially relevant when a user exports or shares a sketch authored by someone else.

Required change:

- Encode embedded JSON for an HTML script context by escaping `<` as `\u003c` and handling U+2028/U+2029, or store payloads in separately encoded data blocks.
- Add hostile-string round-trip tests containing `</script>`, tags, quotes, Unicode separators, and ampersands.
- Add a restrictive CSP to generated standalone HTML where feasible.

## Security hardening

### P2: Security headers are absent

There is no `public/_headers` or equivalent middleware policy. Add and test at least:

- `Content-Security-Policy`, starting in report-only mode because Monaco workers, generated object URLs, WebSockets, and WebGL assets need deliberate directives
- `Strict-Transport-Security`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy`
- `Permissions-Policy` for camera/microphone/sensors/fullscreen
- `frame-ancestors` through CSP to prevent clickjacking

The session cookie in `functions/api/[[path]].ts:101-104` is HttpOnly and SameSite=Lax, which is good. Strengthen it to a `__Host-` cookie in production, always set `Secure` there, and validate `Origin`/`Sec-Fetch-Site` on state-changing requests as defense in depth.

### P2: Server errors are disclosed and misclassified

`functions/api/[[path]].ts:878-880` returns the raw exception message to the client and maps all failures to HTTP 400. Database constraint details and internal assumptions can leak, while outages become non-retryable client errors and are harder to alert on.

Use typed application errors for expected 4xx responses. Log unexpected errors with a request ID and return a generic 500. Preserve 409, 413, 415, 429, and 503 semantics.

### P2: Request bodies are parsed before reliable resource limits

`requestBody` calls `request.json()` without checking `Content-Length` or streaming bounds. Thumbnail base64 is decoded before its decoded size is rejected at `functions/api/[[path]].ts:469-490`. Apply endpoint-specific encoded-body limits before parsing, reject unsupported content types with 415, and validate base64 length/magic bytes before allocating the final buffer.

### P2: Vendored GUI contains unsafe HTML sinks

`src/shaderlibrary/thirdparty/tweaks/tweaks/gui.js:1276-1287` inserts labels with `innerHTML`/`insertAdjacentHTML`, and other GUI paths replace `innerHTML`. Most application UI correctly uses `textContent`, but collaborative/user-controlled tweaks make this vendored surface worth treating as untrusted.

Replace text-only paths with `textContent`, explicitly sanitize the few markup paths, and test malicious labels. A CSP is necessary containment but not a replacement for safe DOM construction.

### P2: DOMPurify dependency is vulnerable

The audit found 18 advisories against DOMPurify 3.2.7 through Monaco 0.55.1. Upgrade Monaco to a release resolving to a patched DOMPurify, then rerun the audit and editor regression tests. Confirm actual Monaco use of the affected sanitizer paths before assigning exploit severity, but do not leave a known XSS-related dependency untracked.

### P2: Authorization semantics are overly compressed

`canRead` treats `editable_by = 'everyone'` as visibility, while `canEditContent` derives edit rights from that same value. This couples discoverability, read access, edit access, room membership, and share-link behavior. Replace the two-field inference with explicit policy/state, for example visibility plus editing policy plus room membership. Centralize it in a tested authorization module shared by every route.

### P2: Malicious shaders can deny service to the client

GLSL is not JavaScript, which limits impact, but a deliberately expensive shader can hang the GPU process/tab, especially in a shared room. Add compile/render watchdog UX, conservative default resolution for untrusted shared sketches, a safe-mode open option, and the ability to leave a room without rendering its latest shader.

## Stability and correctness

### P2: Partial initialization is intentionally left undisposed

When `activeExperiment.init` throws, `src/shaderlibrary/Main.ts:1607-1619` avoids `destroy` because fields may be incomplete. Any resources/listeners allocated before the exception can leak. Make experiment initialization transactional: register cleanups as resources are created, or require idempotent `dispose` that tolerates partial state.

### P2: WebGL context loss is not handled

No `webglcontextlost`/`webglcontextrestored` handling was found. Mobile browsers and GPU resets can permanently blank the editor. Prevent default on context loss, pause the loop, release UI promises, show recovery state, and recreate renderer/experiment resources on restore.

### P2: Screenshot-coupled saves can hang after the revision already committed

`saveRuntimeSketch` commits the revision and then awaits `requestScreenshot` at `src/shaderlibrary/Main.ts:1211-1217`. That promise resolves only through a later render/capture path. A paused/lost context or failed capture can leave the save UI pending even though D1 already contains the revision. Treat content commit and thumbnail capture as separate states; time out/reject capture and report “saved, thumbnail failed.”

### P2: Client requests mostly have no timeout or cancellation

Only `me()` has a five-second abort. Saves, lists, exports, login, thumbnails, and admin operations can wait indefinitely. Add a shared request wrapper with endpoint-appropriate timeouts, abort on navigation, retry only idempotent operations, and distinguish offline/timeout/server validation errors.

### P2: User deletion can fail because ownership is not the only reference

`deleteStudent` checks only whether the user owns a sketch at `functions/api/[[path]].ts:786-795`. A user can also be referenced as `sketch_revisions.created_by` or a room creator/member. Foreign-key rejection then leaks as a generic 400. Define deletion semantics: deactivate users, anonymize authorship, or explicitly check and report every dependency. Deactivation is safer for an educational archive.

### P2: Archive/delete operations span D1 and Durable Objects without recovery

Deleting a sketch closes/deletes Durable Object state before deleting D1 (`functions/api/[[path]].ts:496-503`). If D1 deletion fails, the database advertises a room whose live state is gone. Similar split-brain risks exist in archive/snapshot transitions. Use idempotent operation states/outbox records and reconcile incomplete transitions.

### P2: Runtime validation is shallow

Types are compile-time only, request bodies are `Record<string, unknown>`, and tweaks accept any valid JSON up to the size limit. Add runtime schemas for every endpoint and persisted document version. Validate finite numeric values, array bounds, nesting depth, allowed metadata fields, maximum list counts, and string lengths.

### P3: The “name” sort sorts by ID

`src/shaderlibrary/Main.ts:1340-1342` uses `a.id.localeCompare(b.id)` for name sorting. It should sort the displayed name/title with a stable ID tie-breaker.

### P3: Browse sorting contains an overwritten sort

`src/shaderlibrary/Browse.ts:211-212` first applies special class-owner ordering, then immediately re-sorts all results by update time. Modern stable sort preserves the first ordering only for identical timestamps, so the class-specific behavior is effectively lost.

### P3: Dead code follows unconditional navigation/return

`src/shaderlibrary/Main.ts:675-702` and `761-819` contain substantial unreachable legacy UI after `return`. Remove it after confirming the new page-routing flow. Dead paths mislead reviewers and tend to retain stale assumptions.

## Performance and scalability

### P1: The vendored GUI renders continuously at 60 Hz

`src/shaderlibrary/thirdparty/tweaks/tweaks/gui.js:3947-3963` calls `renderLoop` from a permanent interval at `1000 / FPS`, even when no input changed. Comments elsewhere note that the GUI rebuilds HTML in hot paths. This competes directly with WebGL rendering, Monaco, collaboration, and mobile battery/thermal limits.

Move to invalidation-driven rendering, stop work when `document.hidden`, and update only changed controls. Profile layout, style recalculation, DOM allocation, and garbage collection before/after.

### P1: Collaboration writes the entire document after edit bursts

`realtime/src/index.ts:161-174` calls `Y.encodeStateAsUpdate(this.doc)` for persistence after a one-second debounce. This becomes increasingly expensive as Yjs history grows. Persist bounded incremental updates, compact at thresholds, and record encoded size/persist latency. Do not compact while sockets are mutating state without an epoch-safe design.

### P2: Existing JavaScript payload is large

The inspected output contains about 3.73 MB of JavaScript. The largest chunks are about 2.02 MB (`editor.api`) and 455 KB (`languageConfigurationRegistry`), followed by application/runtime chunks around 383 KB and 350 KB. Monaco is lazy-loaded for editor mode, which is good, but first editor load is still heavy.

Actions:

- Measure compressed transfer and parse/evaluation time on the target classroom devices.
- Import only the Monaco editor features/languages/actions used by this application.
- Keep Three/WebGPU/capture codecs behind feature-specific dynamic imports.
- Set bundle-size budgets in CI per entry/chunk rather than optimizing against raw totals alone.

### P2: Icon assets and CSS are massively over-included

`src/page/css/icons.css` is about 1,660 lines/104 KB and maps the complete icon collection. The repository tracks 334 icon-package files while the application uses a small subset. Generate a used-icon subset or use a compact SVG sprite. This reduces CSS parse work, public files, cache churn, and maintenance.

The local `public/icons/public-domain-icons/.git` directory is also copied into the existing `dist`; one pack file alone is about 364 KB. It is not tracked by the outer repository, so clean CI may differ from local deployment. Remove nested repository metadata from `public` and make the build reject hidden VCS data in output.

### P2: Export All is sequential, memory-heavy, duplicated, and collision-prone

Nearly identical implementations exist in `Browse.ts:152-179` and `User.ts:7-30`. They download sketches/thumbnails serially, retain every file in memory, create an uncompressed ZIP, and copy buffers again in `zip.ts:28-67`. Duplicate sanitized titles overwrite entries because the archive is a record keyed by folder path.

Extract one export service, assign collision-safe folders, use bounded concurrency, stream/compress the ZIP when available, show progress/cancel, and test large collections. Consider a server-side export for accounts exceeding a client-memory threshold.

### P2: Lists and correlated counts are unbounded

Sketches, rooms, users, and revisions have no pagination. `listRooms` performs correlated membership/count subqueries for every row. Add stable cursor pagination, response field selection, and query-plan checks against realistic data volumes. Cache low-churn classes/categories/sections with validation.

### P2: The editor loop renders even with no active experiment

`src/shaderlibrary/Main.ts:2120-2181` schedules itself continuously and calls renderer paths even when `activeExperiment` is null. Pause or reduce work when no sketch is active, the document is hidden, the canvas is offscreen, or rendering is explicitly paused. Ensure collaboration persistence remains independent of visual frame rate.

### P3: Full-state comparisons repeatedly stringify objects

Collaboration and autosave use `JSON.stringify` for equality, including a 250 ms tweak poll in `src/shaderlibrary/Main.ts:2778-2795`. Track mutations/versions at the source and debounce from actual change events. This will also avoid serialization-order edge cases.

## Architecture and maintainability

### Split the three largest modules

- `Main.ts` mixes routing, login, library/admin legacy UI, global mutable editor state, collaboration, persistence, capture, WebGL timing, fullscreen, and navigation.
- `ShaderCanvas.ts` mixes shader preprocessing/compilation, textures, passes, capture, debug rendering, resize, uniforms, webcam, and lifecycle.
- `CodePanel.ts` mixes Monaco models, compilation, file persistence, capture UI, sketch settings, revisions, timelines, and panel resizing.

A practical target architecture:

- `AppRouter` owns navigation generations and page lifetime.
- `SketchSession` owns one sketch’s experiment, renderer bindings, collaboration, dirty state, and disposal.
- `SketchRepository` is the typed HTTP client and persistence boundary.
- `CollaborationSession` owns membership-aware socket/Yjs behavior and quotas.
- Independent editor controllers own code, metadata, capture, revisions, and timeline UI.
- Renderer services own shader compilation, textures, passes, and context recovery with explicit `dispose` contracts.

Avoid a broad rewrite. Extract one boundary at a time behind characterization tests, starting with authorization and `SketchSession` lifecycle.

### Backend and realtime code are outside TypeScript validation

`tsconfig.json:33-34` includes only `src` and `vite.config.ts`. The green `pnpm typecheck` result therefore says nothing about the Pages function or Durable Object. Add separate Cloudflare-aware tsconfigs for frontend, Pages, and realtime, plus a root script that runs all three.

### Strict mode is weakened

`noImplicitAny` is explicitly disabled despite `strict: true`, and the source contains broad `any` use and 138 sampled non-null assertion patterns. Some dynamic GUI/WebGL values need flexible types, but persisted/network boundaries should be exact. Turn `noImplicitAny` back on incrementally and replace DOM assertions with initialization-time element validation.

### Dead and obsolete files should be removed

No imports were found for `Home.ts`, `PageState.ts`, `StateMachine.ts`, their `Queue.ts` dependency outside that dead path, `src/page/home.html`, or `src/page/about.html`. `src/shaderlibrary/style.css` also appears unused; the application imports `src/page/css/style.css`. Verify with a clean build graph, then delete or restore a real route for them.

`src/shaderlibrary/utils/ui-utils.ts` declares legacy `any` aliases and says its prior dependency was removed. Verify usage and delete if unreferenced.

### Generated export-roundtrip directories are committed as production experiments

There are 25 tracked `export-roundtrip-*` experiment directories (50 files), representing only five unique shader bodies. Their timestamp names and repetition indicate test artifacts, yet the project registry globs them as real sketches. Move fixtures under a test-fixtures directory outside production globs, clean them after tests, and ensure the round-trip script uses a temporary directory.

### Vendored third-party code needs an ownership/update policy

The modified `tweaks` package is checked into `src` alongside declarations and documentation. Record upstream version/commit, local patch set, update procedure, security contact, and a reproducible way to regenerate it. Exclude its CLI/readme/declarations from browser/package output unless required.

### API routing needs decomposition

`functions/api/[[path]].ts` is an 829-line router, policy layer, validator, hashing implementation, query repository, and serializer. Split by auth, sketches/revisions, rooms, and admin configuration while centralizing error mapping, runtime schemas, authorization, and transaction helpers. This makes route-level tests possible without deploying the entire app.

### Configuration/documentation drift

- `createRoom` exposes `type`/`sectionId` on the client, but the server hardcodes `roomType = "invite"`; an admin-supplied section ID conflicts with the database check that invite rooms have no section.
- `peerDependencies.three` is unusual for a private application that already lists Three in dev dependencies; make it a normal runtime dependency if bundled runtime code needs it.
- Package version `0.1.0` and generic name `restofus_work` do not support release traceability. Add release/build identifiers visible in diagnostics.
- The repository has no lint/format configuration, automated dependency updates, or documented architecture/ADR for the split Pages/Worker deployment.

## UX and accessibility

### P1: User zoom is disabled

`index.html:7-13` sets `maximum-scale=1` and `user-scalable=no`. This blocks a core accessibility tool and conflicts with WCAG expectations. Remove both. Solve iOS input zoom with accessible input font sizing and responsive layout, not a global zoom ban.

### P1: Keyboard focus is broadly invisible

`src/page/css/elements.css:37-58` removes outlines from every button and square button, but replacement `:focus-visible` styles exist only for a few menu components. Add a consistent high-contrast focus ring for every interactive element, including custom sliders, cards, tabs, resize handles, Monaco-adjacent controls, and links.

### P1: Global touch and selection restrictions are too broad

`src/page/css/elements.css:159-171` disables selection and touch actions for the whole document. This impairs scrolling, copying help/error text, assistive gestures, and browser navigation. Restrict `touch-action: none` and `user-select: none` to the canvas and actual drag handles; explicitly permit pan/selection in page content, forms, help, revisions, admin, and browse views.

### P2: Dialogs and menus lack complete semantics/focus management

Help, revision, account, and menu overlays are ordinary div/section/nav elements. Add `dialog` or correct roles, `aria-modal`, labelled titles, initial focus, focus trapping, Escape handling, and restoration to the invoking control. Keep `aria-expanded` synchronized on menu buttons. Announce save/loading errors with appropriate live regions.

### P2: Fixed/global layout assumptions need device testing

The CSS relies heavily on fixed positioning, hidden overflow, full viewport sizing, and forced panel hiding in portrait. Test keyboard-open states, small landscape phones, tablets, browser zoom at 200–400%, safe areas, reduced motion, high contrast, and screen readers. Use dynamic viewport units where they solve browser chrome issues and maintain a non-canvas scroll path for forms/content.

### P2: Visible encoding defects exist

`src/page/edit.html:84,90,92` contains mojibake for pause/previous/next glyphs. Similar corrupted punctuation appears in runtime strings when read from source. Normalize files to UTF-8, replace fragile symbol text with accessible SVG/icons plus labels, and add a repository encoding check.

### P2: Loading/error states need actionability

Several async actions set text and then await indefinitely; many fire-and-forget handlers only log failures. Standardize pending/disabled states, prevent double submission, preserve the last usable screen, and offer retry/offline recovery. Destructive actions should identify what will be deleted and whether revisions can be recovered.

### P3: The manifest is incomplete

The web manifest has no icon set, screenshots, or stable absolute start URL. If installability matters, add required icons and validate installation. If it does not, remove unsupported PWA implications.

## Database and operational review

### Add schema invariants

Recommended database constraints/migrations:

- Foreign key from `sketches.current_revision_id` to revisions cannot be expressed simply without a cycle, but application/database checks should guarantee the revision exists and belongs to the sketch.
- Validate `is_draft`, `compiled`, and `invite_enabled` as boolean 0/1 values.
- Add length checks where practical and enforce the same limits in runtime schemas.
- Decide whether `source_sketch_id` is an auditable reference or free text; index/reference it accordingly.
- Add indexes based on measured plans for active room listing and member authorization.
- Add a user active/deactivated state rather than deleting historical identities.

### Migrations need preflight and rollback procedure

The deployment instructions run remote migration separately from deploy, with no compatibility contract between old/new code. Adopt expand/migrate/contract changes, take a verified pre-deploy backup for destructive migrations, record applied application version, and document rollback behavior.

### Backup existence is not restore confidence

`.github/workflows/d1-backup.yml` exports daily and retains artifacts, which is useful. It does not validate the SQL by restoring it or alert on semantic corruption. Add a scheduled restore into an isolated database, run integrity/count checks, and record restore time/object counts. Pin GitHub Actions by commit SHA for supply-chain hardening.

### Deployment safety is incomplete for the realtime worker

The Pages deploy script builds first, satisfying the repository rule. `deploy:realtime` deploys the Worker directly without a build/typecheck gate, and deploying Pages and realtime separately can create protocol/schema skew. Create one release workflow that typechecks all targets, builds once, applies compatible migrations, deploys realtime/Pages in a documented order, performs smoke checks, and supports rollback.

### Add observability

At minimum record structured events/metrics for:

- login successes/failures/rate limits
- request latency/error class by route
- D1 query/batch failures and revision bytes created
- room connections, members, message/update sizes, encoded document size, persist/snapshot latency
- WebSocket closes by code
- client build version, WebGL context loss, shader compile failure, autosave failure, and recovery use

Do not log shader source, tweak documents, passwords, tokens, cookies, or full invite URLs.

## Test strategy

Current automated coverage is effectively one focused downsampling suite. The export round-trip and auth scripts are ad hoc rather than a repeatable CI matrix. Highest-value additions:

1. Authorization matrix tests for every sketch visibility/editing/room state across owner, same-section student, other-section student, joined member, unjoined user, and admin.
2. API integration tests against local D1 for login/session expiry, create/update/delete, content limits, pagination, conflict handling, atomic category/class updates, and unexpected-error mapping.
3. Durable Object tests for join enforcement, oversized/repeated updates, reconnect/hibernation, alarm snapshots, concurrent manual/alarm snapshots, archive/re-enable epochs, and socket cleanup.
4. Editor session tests for out-of-order navigation, offline autosave, emergency shader recovery, save-versus-thumbnail failure, and switching during lazy imports.
5. Export tests for duplicate titles, large archives, hostile `</script>` payloads, Unicode, and corrupt thumbnail responses.
6. Renderer tests for resource disposal, compile failure, context loss/restore, texture failure, and bounded resolution.
7. Playwright accessibility/navigation smoke tests for login, browse, edit, revisions, admin, keyboard-only use, mobile viewport, and 200% zoom.
8. CI gates for all-target typecheck, lint, unit/integration tests, audit policy, migration validation, bundle budgets, and forbidden files in `dist`.

Tests should use temporary directories/databases and always clean up. The committed `export-roundtrip-*` production-glob artifacts are evidence that current test isolation is insufficient.

## Recommended implementation order

### Phase 0: Immediate containment

1. Rotate seeded production credentials and revoke sessions.
2. Restrict room listing/loading/socket upgrade to authorized membership.
3. Add login and WebSocket/update rate limits.
4. Cap collaborative visible/encoded state and block oversized snapshots.
5. Upgrade Monaco/DOMPurify and add baseline security headers.
6. Fix emergency shader restore and HTML-export script escaping.

### Phase 1: Data integrity and lifecycle

1. Add navigation generations/abort handling and a `SketchSession` owner.
2. Implement room archive epochs, disconnect/reset behavior, and reconciliation.
3. Make category/class changes atomic.
4. Separate content saves from thumbnail saves and add timeouts.
5. Add quotas, revision retention, and pagination.
6. Cover these flows with API, Durable Object, and browser integration tests.

### Phase 2: Performance and maintainability

1. Make GUI rendering invalidation-driven and pause hidden/offscreen work.
2. Change Yjs persistence to bounded incremental updates plus compaction.
3. Split `Main`, `CodePanel`, `ShaderCanvas`, and the API router along ownership boundaries.
4. Remove dead UI code/styles and move generated fixtures outside production globs.
5. Subset icons and Monaco features; enforce bundle budgets.
6. Consolidate and stream exports.

### Phase 3: UX, accessibility, and operations

1. Restore zoom, focus visibility, selection, and normal touch behavior outside the canvas.
2. Add accessible dialog/menu behavior and responsive/high-zoom testing.
3. Add all-target CI/release gates, versioned releases, restore drills, and production observability.
4. Document architecture, authorization rules, data retention, incident response, and vendored-code update ownership.

## Definition of “production ready”

Before treating the application as production-ready, require all of the following:

- An unjoined authenticated user cannot discover, load, connect to, or mutate an invite room.
- No known default administrator/student credentials exist in production.
- All three TypeScript targets pass typecheck and the critical authorization/data-recovery tests run in CI.
- Collaboration has enforced size/rate/connection limits and tested archive/re-enable behavior.
- Autosave/emergency recovery restores exact shader and tweaks content after simulated failures.
- Revision storage is quota-bound and paginated with a documented retention policy.
- Known audit findings are resolved or explicitly risk-accepted with exploitability evidence.
- CSP/security headers are deployed and verified.
- Keyboard use, zoom, focus, and touch scrolling pass an accessibility smoke test.
- A backup has been restored successfully in an isolated environment.
- The deploy workflow builds first, deploys compatible Pages/realtime versions, and performs post-deploy smoke checks.
