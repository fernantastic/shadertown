# Shadertown

A web editor for shader sketches in GLSL. Includes a timeline editor, collaborative shader editing and many more features.

Uses Cloudflare Pages and Workers, D1 as a database and R2 for storage (no Cloudflare account required to run locally).

## Install
~~~powershell
git clone https://github.com/fernantastic/shadertown.git
cd shadertown
~~~

Install the dependencies with Node.js 22 or later.

~~~bash
npx --yes pnpm@11.21.0 install
pnpm site:sync
~~~

Start the complete local app with live reload:

~~~bash
npx --yes pnpm@11.21.0 dev:full
~~~

Open the URL printed by Vite, not the latest one by Wrangler. Usually [http://127.0.0.1:3001](http://127.0.0.1:3001).

## Cloudflare setup (For hosting online)

1. Set your `slug` and `title` in `site.config.json`. In Cloudflare, create the Pages project `<slug>`, D1 database `<slug>-atproto-db`, and R2 buckets `<slug>-assets` and `<slug>-exports`.
2. Copy `site.local.example.json` to `site.local.json` and fill in your Cloudflare account ID (`accountId`) and D1 UUID (`databaseId`). Run `pnpm site:sync` to generate the ignored Wrangler configs.
3. Run `pnpm db:migrate:remote` and `pnpm deploy:realtime`. Set `ATPROTO_PRIVATE_JWK` as a Pages secret with an ES256 private JWK and configure approved identities below, then run `pnpm deploy` from `online`.

### Approved Bluesky and AT Protocol identities

In Cloudflare, open **Workers & Pages → your Pages project → Settings → Variables and Secrets**. Add the following values for **Production** and separately for **Preview** if you use the testing deployment. Use the same settings location as `ATPROTO_PRIVATE_JWK`. Changes take effect on the next deployment. [Cloudflare Pages environment variables](https://developers.cloudflare.com/pages/configuration/build-configuration/#environment-variables)

- `ATPROTO_APPROVED_DIDS` contains approved account DIDs separated by commas or whitespace. Copy each account's DID, which starts with `did:plc:` or `did:web:`.
- `ATPROTO_ADMIN_DID` contains the single DID that receives the admin role at sign-in. This identity is automatically approved.

For local Pages development, set the same keys in `.dev.vars` beside `wrangler.jsonc`. If both values are empty, sign-in is closed to everyone. Removing a DID blocks subsequent authenticated requests from that identity unless it is still configured as the admin.

## AT Protocol Spaces

Shadertown can use a private member Space for sign-in and a separate personal Space for a recoverable copy of its application data. The personal Space is owned by the configured administrator. An invitation grants access to the app, where Shadertown still applies sketch visibility, class, collaboration, and admin permissions. [AT Protocol Spaces guide](https://atproto.com/guides/spaces)

### Configure a deployment

1. Apply D1 migrations, including `0042_atproto_spaces.sql`. Use a Spaces-enabled PDS for the admin and invited accounts.
2. On Pages, set `ATPROTO_ADMIN_DID` and set `ATPROTO_MEMBERSHIP_DID` to that same DID to let Shadertown provision and manage invitations. For a separately managed authority, set `ATPROTO_MEMBERSHIP_DID` to its DID and have it create a private `com.atproto.memberspace.policy` Space of type `dev.pages.shadertown.membership` with key `members`. Keep public read and write disabled.
3. Set `ATPROTO_STORAGE_KEY` as a secret. Generate a 32-byte value encoded in base64 with `openssl rand -base64 32`. Save a copy with your recovery credentials. The key protects the administrator's OAuth grant and larger row blobs.
4. Sign in by entering the administrator's handle and approve the Space and blob grants. This creates or opens `dev.pages.shadertown.workspace/data` on that account's PDS and queues existing D1 rows. When the administrator also owns the sign-in Space, this provisions it during the same sign-in.
5. Give the scheduled showcase Worker the same `ATPROTO_ADMIN_DID`, `ATPROTO_MEMBERSHIP_DID`, `ATPROTO_PRIVATE_JWK`, and `ATPROTO_STORAGE_KEY`. Run `pnpm exec wrangler deploy --config showcase-renderer/wrangler.jsonc`. Its existing minute schedule also drains the Workspace queue. Use a separate database and administrator account for an isolated preview deployment.

The Space and record schemas are in [lexicons](lexicons/dev/pages/shadertown). The OAuth scopes name their collections explicitly. For a local OAuth check, use a `127.0.0.1` origin and a real test account on a Spaces-enabled PDS.

### Invite users and monitor backfill

The configured administrator can call the following endpoints from an authenticated Shadertown tab. Use a Space invitation with read access to admit an account.

| Method and path | Purpose |
| --- | --- |
| `GET /api/admin/spaces/members` | List invitations when the app administrator owns the sign-in Space. Pass the returned `cursor` to continue. |
| `PUT /api/admin/spaces/members` | Invite the account supplied in a JSON body such as `{"did":"did:plc:…"}`. |
| `DELETE /api/admin/spaces/members` | Remove the account supplied in the same JSON body and clear its existing Shadertown sessions. |
| `GET /api/admin/spaces` | Show the workspace URI, pending row count, and any sync error. A `null` response means the workspace is still unlinked. |
| `POST /api/admin/spaces/sync` | Start a sync batch from a same-origin request. Useful for local testing. |

The membership proof is checked on each sign-in and grants a one-hour app session. Removing someone through another Space client takes effect for their next sign-in. If membership is unconfigured, Shadertown uses the DID allowlist described above.

The backfill covers users and roles, sections, classes, categories, sketches and demos with their revisions and thumbnails, aliases, provenance, collaboration room metadata, public links, and showcase configuration and publication metadata. D1 serves application reads and journals changes for asynchronous sync. Texture objects and rendered video use R2 or Cloudflare Stream, and active collaborative documents use the realtime Worker. Browser sessions, OAuth flow state, and render leases are operational data.

### Recover from a workspace export

Export during a quiet period with zero pending rows. The export checks that all pages came from the same Space revision. For the CLI, set `SHADERTOWN_SESSION_TOKEN` to the current administrator's Shadertown session cookie value. Treat the export and generated SQL as private.

~~~bash
umask 077
node scripts/export-spaces.mjs https://YOUR-SHADERTOWN-ORIGIN > workspace.ndjson
node --experimental-strip-types scripts/restore-spaces.mjs workspace.ndjson > workspace-restore.sql
~~~

Apply the SQL to a freshly migrated database for the same app origin. Confirm that the restore completed and reconnect with the same admin account and storage key before routing application traffic there. Recover R2 buckets and realtime state from their own backups.

## Local browser authentication

For local D1 browser checks, set `ATPROTO_ADMIN_DID=did:web:e2e.invalid` in
`.dev.vars` before starting the local Pages backend. Run `pnpm test:auth`
against `http://127.0.0.1:8788`, or set `BASE_URL` to the loopback URL
printed by Vite when using the local D1 backend. The helper creates an
AT Protocol user and session in local D1, checks the session against the
app, and saves browser state to `playwright/.auth/local-state.json`.
Use the backend's Wrangler persistence directory for the fixture.

To verify the OAuth sign-in itself, configure a real approved DID locally
and set `TEST_ATPROTO_HANDLE` before running `pnpm test:auth`. Complete
authorization in the browser that opens. Use a `127.0.0.1` URL with either
mode.

## Develop in VS Code or Zed

The repository includes equivalent tasks for both editors. Run **Setup: Install Dependencies** once, then use **Develop: Demo App (Login + Hot Reload)**.

- VS Code: open the Command Palette and choose **Tasks: Run Task**.
- Zed: open the task picker with `Cmd+Shift+R` on macOS or `Ctrl+Shift+R` on Windows.

## Common commands

~~~bash
npx --yes pnpm@11.21.0 dev:full             # Develop with live reload
npx --yes pnpm@11.21.0 dev:local            # Build and run the local app
npx --yes pnpm@11.21.0 typecheck            # Check TypeScript
npx --yes pnpm@11.21.0 build                # Create a build
npx --yes pnpm@11.21.0 db:migrate:local     # Apply local database migrations
~~~

## Upload showcase videos

1. Create R2 S3 access keys with Object Read & Write access scoped to `<slug>-exports`. Run `rclone config` and create an S3 remote named `r2` with provider **Cloudflare R2**. Use your account’s R2 S3 endpoint and set `no_check_bucket = true`. [Cloudflare rclone setup](https://developers.cloudflare.com/r2/examples/rclone/)
2. Run `pnpm upload:showcase-videos ~/Desktop/showcase` or the Zed task **Showcase: Upload Videos to R2**. The script reads `slug` from `site.config.json`, copies top-level MP4 and WebM files to `r2:<slug>-exports/showcase/`, and skips existing objects.

## Optional Cloudflare Stream

`useLegacyVideoExportAndPlay` is `false`. Showcase uses realtime playback when Stream is unconfigured and no published video is available.

1. Enable Stream, set `streamCustomerHost` in `site.local.json` to your `customer-<code>.cloudflarestream.com` hostname, then run `pnpm site:sync` and apply the D1 migrations. The generated production Pages and renderer configs use your existing `accountId`.
2. Set `STREAM_API_TOKEN` (Stream Write) and `SHOWCASE_RUNNER_TOKEN` as Pages secrets, then deploy Pages. Keep a copy of the runner token in a private local file.
3. On the Mac, set `SHOWCASE_RUNNER_TOKEN_FILE` and run `./showcase-renderer/run-mac.sh`. The runner defaults to `https://<slug>.pages.dev`. Enable **Play demo video** in Showcase to prefer video.

For scheduled Stream processing, set `STREAM_API_TOKEN` on the generated `<slug>-showcase-renderer` Worker and deploy it using `showcase-renderer/wrangler.jsonc`.

## Repository structure

~~~text
src/
├── main.ts
├── projects/
│   └── site/
│       ├── project.json
│       ├── assets/
│       ├── includes/
│       ├── textures/
│       └── experiments/
└── shaderlibrary/
    ├── assets/
    ├── extensions/
    ├── includes/
    └── tweaking/
~~~

## Acknowledgments

* Codex/Claude was used

See [THIRD_PARTY.md](THIRD_PARTY.md) for acknowledgments of included third party source code.
