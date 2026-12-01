# Rest of Us

A shared web editor for shader sketches. Uses Cloudflare Pages Functions and D1 (no account required required to run locally).

## Install

### Windows
1. Install [Git for Windows](https://git-scm.com/download/win).
2. Install [Node.js 20 or newer](https://nodejs.org/en/download).
3. Open PowerShell, clone the repository, and enter its folder:

~~~powershell
git clone https://github.com/fernantastic/restofus-tool.git
cd restofus-tool
~~~

### macOS

1. Install Git: Open Terminal and install Apple's command-line tools, which include Git:

~~~bash
xcode-select --install
~~~

2. Install [Node.js 20 or newer](https://nodejs.org/en/download).
3. Open a new Terminal window, clone the repository, and enter its folder:

~~~bash
git clone https://github.com/fernantastic/restofus-tool.git
cd restofus-tool
~~~

## Develop with live reload

Install the dependencies once:

~~~bash
npx --yes pnpm@11.21.0 install
~~~

Start the complete local app with live reload:

~~~bash
npx --yes pnpm@11.21.0 dev:full
~~~

Open the URL printed by Vite, not the latest one by Wrangler. Usually (http://localhost:3001)[http://localhost:3001] 

The initial local accounts are:

| Role | Username | Password |
| --- | --- | --- |
| Administrator | `demo-admin` | `demo-admin-password` |
| Student | `demo-student` | `demo-student-password` |

The administrator can create more accounts after signing in. All application data stays on the local computer.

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
npx --yes pnpm@11.21.0 reset:local-password # Reset a local password
~~~

## Automatic showcase video exports

The Mac runner claims jobs from the showcase export queue and uses local Chrome to render one 1080p60 MP4 per demo revision. It uploads the master to the app's R2 bucket, and Cloudflare Stream prepares the playback versions. Manage paused or failed jobs in **Configure Showcase → Video export queue**.

### Set up the app

1. Apply D1 migrations `0035_showcase_video_exports.sql` and `0036_showcase_stream.sql` in the environment you want to render for, and deploy the app with its `VIDEO_EXPORTS` R2 binding. For a test deployment, use its own D1 database and R2 bucket.
2. Enable Cloudflare Stream and configure the app with `STREAM_ACCOUNT_ID`, `STREAM_CUSTOMER_HOST` (the `customer-<code>.cloudflarestream.com` hostname), and the secret `STREAM_API_TOKEN` with Stream Write access.
3. Keep `useLegacyVideoExportAndPlay` set to `false` in `public/features.json`. Enable **Play demo video** in the showcase settings when the player should prefer video.
4. Generate a runner token on the Mac and keep it outside the repository. Add the same value as the app's `SHOWCASE_RUNNER_TOKEN` secret in Cloudflare. The following command targets the main Pages project, `restofus-tool`. For an isolated Pages project, substitute its project name.

~~~bash
mkdir -p "$HOME/.config/restofus"
(umask 077; openssl rand -hex 32 > "$HOME/.config/restofus/showcase-runner-token")
pnpm exec wrangler pages secret put SHOWCASE_RUNNER_TOKEN \
  --project-name restofus-tool < "$HOME/.config/restofus/showcase-runner-token"
~~~

Generate the token once. Reuse the same file on subsequent runs.

For the isolated `restofus-af0jh-render-check` Worker, use `pnpm exec wrangler secret put SHOWCASE_RUNNER_TOKEN --name restofus-af0jh-render-check < "$HOME/.config/restofus/showcase-runner-token"`.

### Export the queue once

On the Mac, clone the repository and run this from its root. Use the HTTPS origin of the deployment where you set the secret. This example targets the main Pages app.

~~~bash
export SHOWCASE_ORIGIN="https://restofus-tool.pages.dev"
export SHOWCASE_RUNNER_TOKEN_FILE="$HOME/.config/restofus/showcase-runner-token"
./showcase-renderer/run-mac.sh
~~~

The launcher installs missing Chrome and a supported Node.js version through Homebrew, then installs the locked npm dependencies. Install [Homebrew](https://brew.sh/) first if the Mac needs Chrome or Node.js. Set `SHOWCASE_CHROME_PATH` to use a Chrome executable in another location.

The one-time command processes waiting exports, checks Stream until they are ready, and exits. Check the export queue for any failed jobs it reports.

### Keep the Mac running exports

Run `./showcase-renderer/run-mac.sh --watch` with the same environment variables to keep polling. On an always-on Mac, run watch mode under a per-user `launchd` agent. Set the same two environment variables in the agent, use absolute paths for the script and token file, and run it under a logged-in user that can launch Chrome. A scheduler can also invoke the one-time command periodically.

## Upload showcase videos manually

In Zed, run **Showcase: Upload Videos to R2** from the task picker and enter the path to your export folder. You can also run `pnpm upload:showcase-videos ~/Desktop/showcase` from the repository root.

The upload requires rclone on your PATH and an `r2` remote with access to `restofus-exports`. It copies top-level MP4 and WebM files to `restofus-exports/showcase/` and skips filenames already in R2.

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

## Acknowledgments

* Codex/Claude was used

See [THIRD_PARTY.md](THIRD_PARTY.md) for acknowledgments of included third party source code.
