#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

require_homebrew() {
  if ! command -v brew >/dev/null 2>&1; then
    printf '%s\n' "Install Homebrew from https://brew.sh/ to install missing runner prerequisites." >&2
    exit 1
  fi
}

node_is_supported() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1)'
}

if ! node_is_supported; then
  require_homebrew
  if ! brew list --versions node@22 >/dev/null 2>&1; then
    brew install node@22
  fi
  export PATH="$(brew --prefix node@22)/bin:$PATH"
  if ! node_is_supported; then
    printf '%s\n' "The showcase runner needs Node.js 22.12 or newer." >&2
    exit 1
  fi
fi

if [[ -z "${SHOWCASE_CHROME_PATH:-}" ]]; then
  export SHOWCASE_CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  if [[ ! -x "$SHOWCASE_CHROME_PATH" ]]; then
    require_homebrew
    brew install --cask google-chrome
  fi
fi

if [[ ! -x "$SHOWCASE_CHROME_PATH" ]]; then
  printf 'Chrome is unavailable at %s\n' "$SHOWCASE_CHROME_PATH" >&2
  exit 1
fi

dependency_checksum="$(shasum -a 256 package-lock.json)"
installed_checksum="$(cat node_modules/.showcase-lock-checksum 2>/dev/null || true)"
if [[ "$dependency_checksum" != "$installed_checksum" || ! -f node_modules/puppeteer-core/package.json ]]; then
  npm ci --ignore-scripts --no-audit --no-fund
  printf '%s\n' "$dependency_checksum" > node_modules/.showcase-lock-checksum
fi

exec node mac-runner.mjs "$@"
