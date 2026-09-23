# Rest of Us

A shared web editor for shader sketches, backed by Cloudflare Pages Functions and D1.

## Development

Requirements: Node.js 20+ and pnpm.

The regular Vite server is useful for frontend-only work. Authentication and cloud persistence require the Pages runtime.

~~~bash
pnpm install
pnpm dev:local
~~~

Other commands:

~~~bash
pnpm typecheck
pnpm build
pnpm preview
~~~

## Cloudflare

The Pages project is `restofus-tool`, and the D1 database is `restofus-f26`. The Pages configuration and D1 binding are in `wrangler.jsonc`. Cloudflare's production branch for this project is `online`.

Apply migrations and deploy with:

~~~bash
pnpm db:migrate:remote
pnpm build
pnpm deploy
~~~

`pnpm deploy` only runs from the local `online` branch and uploads explicitly to the `online` production branch. To deploy a preview from the local `testing` branch, run `pnpm deploy:testing`; it builds first and uploads explicitly to the `testing` preview branch at `https://testing.restofus-tool.pages.dev`. Both scripts stop before building or uploading if the local branch does not match. Do not use a bare `wrangler pages deploy` command, which may infer the current branch.

The preview currently uses the D1 and realtime worker bindings in `wrangler.jsonc`. These are not isolated from production, so actions in the preview can affect live data. Configure separate preview bindings before using it for destructive tests.

## Database backups

D1 Time Travel is enabled automatically and provides point-in-time recovery for 7 days on the Free plan or 30 days on a paid plan. The `D1 backup` GitHub Actions workflow also exports the complete database every day at 03:17 UTC and keeps each SQL export for 90 days.

To enable the daily export, add a GitHub repository Actions secret named `CLOUDFLARE_API_TOKEN`. Use a Cloudflare API token with `D1:Read` access for account `86cf8adfd8802e7637a4a5128b9f15de`, then run the workflow manually once from the repository's Actions page to verify it. Backups can be downloaded from an individual workflow run's Artifacts section.

To make an immediate local backup:

~~~bash
npx wrangler d1 export restofus-f26 --remote --skip-confirmation --output=restofus-f26.sql
~~~

`migrations/0001_initial.sql` creates the two initial sections, five student accounts, and the professor account. Replace the seeded password hashes when rotating those initial credentials.

## Common operations

Run these commands from the repository directory.

Install or update dependencies:

~~~bash
pnpm install
~~~

Create or update the local D1 database:

~~~bash
pnpm db:migrate:local
~~~

Apply database migrations to the live Cloudflare database:

~~~bash
pnpm db:migrate:remote
~~~

Start the full local site, including the local database:

~~~bash
pnpm dev:local
~~~

Check TypeScript without creating a build:

~~~bash
pnpm typecheck
~~~

Create a production build:

~~~bash
pnpm build
~~~

Deploy the web application to production from `online`. This also creates a fresh build:

~~~bash
pnpm deploy
~~~

Deploy the preview from `testing`. This also creates a fresh build:

~~~bash
pnpm deploy:testing
~~~

Deploy the realtime worker:

~~~bash
pnpm deploy:realtime
~~~

Export a backup of the live database:

~~~bash
npx wrangler d1 export restofus-f26 --remote --skip-confirmation --output=restofus-f26.sql
~~~

Reset the local development password:

~~~bash
pnpm reset:local-password
~~~

Run the downsampling test:

~~~bash
pnpm test:downsampling
~~~

Cloud sketches contain `shader.frag`, `tweaks.json`, and `thumbnail.jpg`. The TypeScript experiment wrappers under `src/projects` are used only to bundle the categorized Professor sketches.

## Textures

Texture manifests are stored with the code that owns them:

- src/shaderlibrary/assets/shaderlibrary-assets.json — the complete, unpruned
  ShaderLibrary texture manifest.
- src/projects/restofus/assets/local-assets.json — reserved for Rest of Us
  project textures.

The manifest contains an R2 base URL and relative texture paths. Texture files
are hosted externally in Cloudflare R2; they are not fetched into the
repository or managed through a fetch step.

## ShaderLibrary

The ShaderLibrary is vendored in src/shaderlibrary/ and is used directly by
the Vite configuration. Three.js is optional. Sketches that need it can use
the extensions/threejspass extension; particles and ThreeWebGPU depend on
that extension.

## Repository structure

~~~text
src/
├── main.ts
├── projects/
│   └── restofus/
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

Categorized repository experiments appear in Professor Shaders. Student-created sketches are loaded from D1 at runtime and do not contain arbitrary TypeScript.


## Acknowledgments

* Scaffolding code was created with Codex and Claude. 

Inspired by:
* [Fragcoord.xyz by Xor](https://fragcoord.xyz/)
* [Shadertoy](https://shadertoy.com)

See [THIRD_PARTY.md](THIRD_PARTY.md) for acknowledgments of included third party source code.

## Licensing

Original Rest of Us source code and assets under `src/projects/restofus/` are
licensed under MIT in `src/projects/restofus/LICENSE`. Original ShaderLibrary
source code and assets under `src/shaderlibrary/` are covered by
`src/shaderlibrary/LICENSE`. Third-party code and assets retain the licenses
listed in `THIRD_PARTY.md` and their accompanying files.
