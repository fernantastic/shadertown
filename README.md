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
