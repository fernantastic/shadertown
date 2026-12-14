# Guest storage and preview setup

Guest projects and revision snapshots live in IndexedDB (`shadertown-guest`).
The browser profile, connected GitHub user ID and per-project sync checkpoints
live in localStorage. Both stores are origin-specific: use the stable branch
URL, not a different deployment hostname for each visit.

## Cloudflare Pages

- Bind an isolated D1 database as `GALLERY` and apply `server/gallery.sql`.
  This is not the existing accounts database (`DB`). Guest mode does not
  populate the gallery from account data.
- Register a dedicated GitHub OAuth app with homepage
  `https://easyshare.shadertown.pages.dev` and authorization callback
  `https://easyshare.shadertown.pages.dev/api/github/callback`.
- Set `GITHUB_CLIENT_ID` and encrypted `GITHUB_CLIENT_SECRET` in the
  Pages environment and redeploy. Pages preview bindings are shared by all
  preview branches; only use them for trusted deployments. Do not put the
  secret into Vite configuration, the repository or a browser bundle.

## Behavior

Connecting requests GitHub's `gist` scope. The access token stays in an
HttpOnly cookie. The app syncs one secret Gist per project, not the whole
IndexedDB revision history. A secret Gist is readable by anyone with its URL.
Projects over 950,000 serialized bytes remain local and report a sync error.
Disconnect stops syncing without deleting projects or Gists. To revoke the
app's grant as well, use GitHub's authorized application settings.

Publishing is separate from sync. The gallery holds a snapshot of the saved
project, including the shaders referenced by a demo. Remove the public link
to unpublish it. Saving a gallery remix creates a local copy.

## Local checks

Run `pnpm exec vite --port 5198` in one terminal. In another:

```sh
node --test scripts/github-oauth.test.mjs scripts/sketch-preview.test.mjs scripts/demo-editing.test.mjs
BASE_URL=http://localhost:5198 CHROME_CHANNEL=chrome node scripts/verify-guest.mjs
BASE_URL=http://localhost:5198 CHROME_CHANNEL=chrome node scripts/verify-github-sync.mjs
```

The browser tests use isolated profiles. The sync test exercises the Pages
handler against an in-memory SQLite database and a mocked GitHub API. It
does not authorize a real account or write to Cloudflare.

For a fresh-profile UI run against the built site, serve `dist` with
`wrangler pages dev` on port 8799 with a disposable local `GALLERY` binding
initialized from `server/gallery.sql`. Run:

```sh
CHROME_CHANNEL=chrome node scripts/verify-guest-ui.mjs
```

This test navigates from `/` and uses the visible editor, picker, playback,
export and delete controls without mocking HTTP. Set `GALLERY_FIXTURES=1`
to also test remixing a public shader titled `Fixture Sky` and a public demo
titled `Fixture Timeline` that uses that shader. These must already be in
the test gallery.
