# Shadertown

A web editor for shader sketches in GLSL. Includes a timeline editor, collaborative shader editing and many more features.

Uses Cloudflare Pages and Workers, D1 as a database and R2 for storage (no Cloudflare account required to run locally).

## Install
~~~powershell
git clone https://github.com/fernantastic/shadertown.git
cd shadertown
~~~

Install the dependencies once:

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
