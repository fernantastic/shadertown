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
~~~

Start the complete local app with live reload:

~~~bash
npx --yes pnpm@11.21.0 dev:full
~~~

Open the URL printed by Vite. The accounts below are created in local D1 on startup.

| Role | Username | Password |
| --- | --- | --- |
| Administrator | `demo-admin` | `demo-admin-password` |
| Student | `demo-student` | `demo-student-password` |

## Hosting online using Cloudflare setup (Free tier is enough)

1. Choose a project ID as your 'slug' e.g. myshadersite. Set your `slug` and `title` in `site.config.json`.
2. In Cloudflare dashboard, create a Pages project `<slug>`, D1 database `<slug>-db`, and R2 buckets `<slug>-assets` and `<slug>-exports`. You can ask the Cloudflare Dashboard AI to do this for you.
3. Rename `site.local.example.json` to `site.local.json` and fill in your Cloudflare account ID (`accountId`) and D1 UUID (`databaseId`). You can ask the Cloudflare Dashboard AI to find these for you.
4. Run `pnpm site:sync` to generate the ignored Wrangler configs.
5. Run `pnpm db:migrate:remote` and `pnpm deploy:realtime`. Run `pnpm deploy` from `online`.
6. Run `pnpm admin:create:remote` once to create the first administrator. Save the generated password, then open `/login` on your site and sign in as `admin`.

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

## Using Cloudflare Stream for demo video exports (optional)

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
