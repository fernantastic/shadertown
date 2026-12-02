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
3. Run `pnpm db:migrate:remote` and `pnpm deploy:realtime`. Set `ATPROTO_PRIVATE_JWK` as a Pages secret with an ES256 private JWK, then run `pnpm deploy` from `online`.

## AT Protocol Spaces

Open `/spaces` and sign in with any AT Protocol account on a Spaces-enabled PDS. The sign-in screen also offers account creation through Bluesky's OAuth provider. Existing AT Protocol accounts can use their own provider by entering their handle. Shadertown needs `ATPROTO_STORAGE_KEY` and database migration `0043_spaces_sessions.sql` for the encrypted browser sessions. Content, invitations, and saved Space links are stored on account PDSes. [AT Protocol Spaces guide](https://atproto.com/guides/spaces)

1. In **Spaces**, choose **Create new space**. Your DID owns the Space, and membership is private until you invite someone. Use **Open another space** to switch Spaces or open an invitation link.
2. In **Space Users**, choose **Invite user** and enter an Atmosphere handle. Choose **Editor** for read and write access or **Viewer** for read access. Use **Copy invite link** on the user’s row and share it with them. The Space owner can change a role or remove access from the same row.
3. **Browse** shows shaders from your active Space. The **Space** button in the header opens its management page. Use **New Shader** in Browse to open the editor. Invited authors create and edit their own shaders in their own repositories, even when they use different PDSes.
4. If you have shaders linked to this DID in the old library, use **Copy my legacy shaders**. Shadertown copies them and their revision history into your private import Space. You can retry interrupted copies. Old public links still use the legacy library.

In **Space Management → Groups**, the Space owner can organize new or existing Space shaders into **Showcase**, **Teacher’s Shaders**, and custom Groups. The two built-in Groups are always available and their contents can be edited. Removing a custom Group preserves its shaders. A Group filters Browse and does not change access to the Space or publish a shader.

Use **Export Shaders** in Browse to select shaders from the current view and download a ZIP of their saved revisions. All Spaces can browse and use the shared R2 texture catalog. If an existing session cannot manage Groups, log out and sign back in to approve the new collection permissions.

- **Sharing.** The shader or demo author can create an unlisted link to its saved revision. Published snapshots include the author's referenced Space Media and can be viewed while signed out. Revoke a link to stop serving its snapshot. To release newer edits, revoke and publish again. Demos require your own copies of their shaders before publishing.
- **Demos and Showcase.** Browse has a **Space Demos** tab and **New Demo**. Demos, revision history, and Showcase queues live in Spaces. Configure the Showcase for an owned Space, then publish its queue to create pinned render jobs. Published Showcases play live while videos are queued. For MP4 delivery, set `SHOWCASE_RUNNER_TOKEN` as a Pages production secret and redeploy Pages. On the Mac, set `SHOWCASE_RUNNER_TOKEN_FILE` to a private file containing the same value and run `./showcase-renderer/run-mac.sh --watch` from the updated branch. The runner uploads to the Cloudflare R2 bucket bound as `VIDEO_EXPORTS`.
- **Party Shaders.** A Space owner can start a room from Browse. Editors can collaborate live and commit their Yjs checkpoints to their own PDS. The shader author can save the shared shader revision. Viewer access is read-only. Shadertown role changes invalidate room access on the next message, and room access granted by another client is refreshed on reconnect after a two-minute lease.
- **Space Media.** Upload an image or audio file in Space Management and copy its URL into a shader texture or audio input. Members can read uploads from their Space. Upload authors can remove media. The shared R2 catalog remains available across Spaces.

Apply D1 migrations `0044`–`0046` and deploy the realtime Worker before updating Pages. Existing users should log out and sign back in to approve the new collection scopes. The publication and job tables track share URLs, render leases, and delivered assets. Editable shader, demo, and room checkpoint data lives on the PDSes.

To assign the Shadertown administrator, set `ATPROTO_STUDIO_ADMIN_DID` in the Pages project to the account’s verified DID. Space membership changes require signing in as the Space owner because the host PDS controls those permissions.

### Legacy deployment and archive

The legacy library and archive retain their original D1, R2, Stream, and realtime bindings. Use `/login?mode=legacy` to access the legacy app. The admin-owned backup Space and existing class library are independent of the user-owned Spaces above. The native flow uses the AT Protocol account identity directly. Legacy D1 user rows and the archive tables are required for existing links, library ownership, demo and showcase playback, and import.

### Host the Spaces on Bluesky

Use Bluesky’s managed PDS for the Shadertown authority account. Bluesky enabled Spaces on its hosted PDS network in the December 2026 public beta. Cloudflare Pages hosts the editor and its OAuth client, while the authority account’s PDS hosts the two Spaces. [Spaces public beta](https://atproto.com/blog/the-spaces-public-beta-is-now-live)

1. Create a dedicated account owned by your Shadertown team at [bsky.app](https://bsky.app/), or designate an existing Bluesky-hosted account. Confirm its recovery email and review the [Bluesky Spaces Terms](https://bsky.social/about/support/tos-spaces) when prompted.
2. Resolve the account handle to its DID and confirm the account’s PDS. Replace the handle in this example. The signed-out probe should return HTTP 401 with `AuthMissing`, which confirms the endpoint exists. The Shadertown OAuth flow discovers the PDS from the account automatically.

   ~~~bash
   handle='YOUR-ACCOUNT.bsky.social'
   did=$(curl -fsSG 'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle' \
     --data-urlencode "handle=$handle" | jq -er '.did')
   pds=$(curl -fsS "https://plc.directory/$did" | \
     jq -er '.service[] | select(.id == "#atproto_pds") | .serviceEndpoint')
   printf 'Authority DID: %s\nPDS: %s\n' "$did" "$pds"
   curl -sS -w '\nHTTP %{http_code}\n' "$pds/xrpc/com.atproto.space.listSpaces"
   ~~~

[Self Hosted Social](https://selfhosted.social/signup) is an independent managed PDS option listed in the same beta announcement. Use that provider’s account signup and copy the resulting account DID. Enter its handle at the Shadertown sign-in screen just as you would for a Bluesky-hosted account.

### Connect the authority account to Shadertown

1. Configure the Cloudflare project above. Apply the D1 migrations with `pnpm db:migrate:remote` before deploying the Pages code that uses `0042_atproto_spaces.sql`.
2. In Pages **Settings → Variables and Secrets**, set both `ATPROTO_ADMIN_DID` and `ATPROTO_MEMBERSHIP_DID` to the authority DID. Keep the existing ES256 `ATPROTO_PRIVATE_JWK` and set `ATPROTO_STORAGE_KEY` as a secret. Set `ATPROTO_MEMBERSHIP_REQUIRED=false` during legacy archive setup to grant access to the configured administrator. Generate the storage key once with `openssl rand -base64 32` and save a copy with your recovery credentials. The generated configuration uses `https://<slug>.pages.dev` as the production OAuth origin.
3. Deploy the Spaces changes to Pages through the repository’s `online` deployment branch. Visit `/api/auth/atproto/client-metadata.json` on the deployed site and confirm its `scope` includes the Shadertown `membership` and `workspace` Space types and that `grant_types` includes `refresh_token`.
4. Sign out of Shadertown if needed. Open `/login?mode=legacy` and submit the authority account’s **handle** through **Sign in with atproto** to request the admin grants. Complete OAuth and approve the Space and blob grants. This provisions the membership Space `dev.pages.shadertown.membership/members` and the personal Space `dev.pages.shadertown.workspace/data`, then queues existing D1 rows for backfill.
5. Deploy the scheduled showcase Worker with `pnpm exec wrangler deploy --config showcase-renderer/wrangler.jsonc`. Set the same `ATPROTO_WORKSPACE_SYNC_TOKEN` secret on Pages and on the scheduled Worker. Generate a separate value with `openssl rand -hex 32`. The Worker calls the Pages sync endpoint on its minute schedule. Pages uses its existing OAuth credentials to drain the queue.
6. As the administrator, open `/api/admin/spaces`. Confirm that `space` is `at:space/<authority DID>/dev.pages.shadertown.workspace/data`, `lastError` is null, and `pending` eventually reaches zero. Check the invitations below, then remove `ATPROTO_MEMBERSHIP_REQUIRED=false` and redeploy to require Space membership. Verify an invited account can sign in after this change. Use a separate database and administrator account for an isolated preview deployment.

For an independently managed membership authority, set `ATPROTO_MEMBERSHIP_DID` to its DID. Have that authority create a Space of type `dev.pages.shadertown.membership` with key `members` and policy `com.atproto.memberspace.policy`. Keep public read and write disabled.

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

The membership proof is checked on each sign-in and grants a one-hour app session. Removing someone through another Space client takes effect for their next sign-in. If membership is unconfigured, the legacy library accepts only the configured administrator.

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
