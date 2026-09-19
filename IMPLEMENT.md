# Saved Versions, Working Drafts, Autosaves, Forks, and Revision History

## Objective

Implement three distinct persistence concepts:

1. The saved revision is the canonical server version established by Create, Save, Restore, Save As, or Fork.
2. The working draft is the owner's unsaved state, restored automatically from local storage in the same browser.
3. Recovery autosaves are server-side safety checkpoints. They appear in revision history but never replace the saved revision, canonical thumbnail, public content, class content, or browse-card state.

The resulting behavior must be:

- A successful compile preserves the working draft locally and may create a recovery revision.
- Leaving or refreshing does not change the canonical sketch shown in Browse.
- Reopening the sketch in the same browser restores the local working draft over the saved server version.
- Revert changes discards the working draft and reloads the saved server version without creating a revision.
- Save promotes the visible working state to the canonical saved revision.
- Save As and Fork copy the visible state, including unsaved changes.
- Opening a historical revision previews that revision without changing the source sketch.
- Restoring a historical revision creates a new saved revision; history is never rewritten.
- Public and class-facing loads always use the saved revision.

## Constraints

- Do not add code comments.
- Do not put application CSS outside `src/page/css/`.
- Reuse existing elements and classes before adding CSS.
- Put revision-panel structure in `src/page/css/layout.css` and revision component/state styling in `src/page/css/components.css`.
- Use existing tokens from `src/page/css/variables.css`.
- Do not build or run tests unless explicitly asked.
- Always build before deployment.
- Do not combine this work with unrelated cleanup.

## Terminology

Use these terms in code and UI:

- `saved revision`: canonical revision established by an intentional user action.
- `working draft`: unsaved local content currently being edited.
- `recovery revision`: an automatic server checkpoint.
- `historical revision`: any explicitly selected revision that is not the saved revision.
- `current saved version`: the saved revision, even when a newer working draft or recovery revision exists.

Do not use `latest version` where it could mean either the saved revision or newest recovery revision. Do not show the status text `autosaved` by itself; use `draft autosaved locally` or `recovery copy saved`.

## Data Model

### Migration

Add `migrations/0017_saved_revisions.sql`.

Add these columns:

```sql
ALTER TABLE sketches ADD COLUMN saved_revision_id TEXT;
ALTER TABLE sketches ADD COLUMN saved_at TEXT;
ALTER TABLE sketch_revisions ADD COLUMN action TEXT;
ALTER TABLE sketch_revisions ADD COLUMN source_revision_id TEXT;
ALTER TABLE sketch_revisions ADD COLUMN trigger TEXT;
```

Keep `sketches.current_revision_id` during this implementation. Redefine it as the newest revision of any kind. It is useful for recovery deduplication but must no longer be exposed or consumed as the canonical revision.

Backfill `saved_revision_id` to the newest revision for each sketch whose kind is `manual` or `create`. Fall back to the existing `current_revision_id` only if no such revision exists. Backfill `saved_at` from that revision's `created_at`.

Backfill revision actions:

- `create` kind becomes `action = 'create'`.
- `manual` kind becomes `action = 'save'`.
- `autosave` kind becomes `action = 'autosave'`.

Do not attempt to infer old restores, forks, or Save As operations that were not previously recorded.

Create indexes for saved-revision lookups and revision grouping if query plans require them. Do not add an index without an actual query that uses it.

### Revision fields

Retain the existing `kind` values for compatibility:

- `create`
- `manual`
- `autosave`

Add a more descriptive `action` with these accepted values:

- `create`
- `save`
- `autosave`
- `restore`
- `fork`
- `save_as`
- `collaboration_snapshot`

Use `kind` to control persistence behavior and grouping. Use `action` to explain why the revision exists.

Use `source_revision_id` for:

- the historical revision used by Restore;
- the source revision used to create a Fork;
- the source revision used to create a Save As copy.

Use `trigger` only for recovery diagnostics. Accepted values are:

- `compile`
- `tweak_change`
- `periodic`
- `collaboration_periodic`

Do not expose `trigger` prominently in the initial UI.

### Sketch timestamps

Use:

- `saved_at` for canonical content changes and Browse thumbnail cache busting;
- `updated_at` for general sketch metadata and activity;
- revision `created_at` for history ordering.

Browse list ordering must not change because of a recovery autosave. Order primarily by `saved_at DESC`, falling back to `created_at DESC` for legacy or malformed data.

Metadata edits such as title or visibility may still update `updated_at`, but they must not alter `saved_at` or `saved_revision_id`.

## Server API

Primary file: `functions/api/[[path]].ts`.

### Server types and summaries

Update `SketchRow` and `sketchSummary`:

- Add `saved_revision_id` and `saved_at`.
- Replace public `currentRevisionId` with `savedRevisionId`.
- Add `savedAt`.
- Use `saved_at` in the canonical thumbnail cache-busting query parameter.
- Do not expose `current_revision_id` unless a later recovery feature genuinely needs it.

Update all ordinary and public sketch loads to default to `saved_revision_id`. An explicit `?revision=` continues to load the requested revision.

Set `historical` by comparing the loaded revision to `saved_revision_id`, not `current_revision_id`.

### Creating revisions

Refactor `addRevision` so its behavior is explicit:

- Validate `kind`, `action`, `sourceRevisionId`, and `trigger` rather than silently converting every non-manual kind to autosave.
- Base omitted shader or tweaks fields on the saved revision for a manual operation.
- Base autosave deduplication on the newest revision content hash so identical recovery revisions are not repeatedly inserted.
- Insert `action`, `source_revision_id`, and `trigger`.
- Always set `current_revision_id` to a newly inserted revision.
- Only `create` or `manual` revisions set `saved_revision_id` and `saved_at`.
- Only an intentional save operation clears `is_draft`.
- Autosaves must not update `saved_revision_id`, `saved_at`, or canonical thumbnail state.

The request shape for revision creation should be:

```ts
{
  shader?: string;
  tweaks?: unknown;
  kind: "autosave" | "manual";
  action: "save" | "autosave" | "restore" | "collaboration_snapshot";
  sourceRevisionId?: string;
  trigger?: "compile" | "tweak_change" | "periodic" | "collaboration_periodic";
}
```

Reject invalid kind/action combinations. At minimum:

- `autosave` kind permits `autosave` and automatic `collaboration_snapshot`.
- `manual` kind permits `save`, `restore`, and intentional `collaboration_snapshot`.

Verify that `sourceRevisionId`, when supplied, belongs to the same sketch for Restore.

### Creating sketches

Extend `createSketch` with:

```ts
action?: "create" | "fork" | "save_as";
sourceRevisionId?: string;
```

The initial revision must set both `current_revision_id` and `saved_revision_id`, with both `updated_at` and `saved_at` set to creation time.

Use:

- `create` for a blank sketch;
- `fork` for the Fork command;
- `save_as` for Save As.

For an online source, validate that `sourceRevisionId` belongs to the readable source sketch. Store it on the initial revision. Preserve the existing sketch provenance chain.

### Thumbnails

Change thumbnail persistence so revision and canonical thumbnails are independent.

Preferred request shape:

```ts
{
  revisionDataUrl: string;
  revisionId: string;
  canonicalDataUrl?: string;
}
```

Rules:

- Every newly created revision may receive its own revision thumbnail.
- Only Create, Save, Restore, Save As, or Fork may update `sketches.thumbnail`.
- Autosave must upload only the revision thumbnail.
- Updating the canonical thumbnail must not modify `saved_at`; the content save already owns that timestamp.
- Reject a revision ID that does not belong to the sketch.
- When no revision thumbnail exists, falling back to the canonical thumbnail remains acceptable.

Update `copyThumbnail` so a newly created sketch receives a canonical thumbnail without pretending to update the source sketch.

### Browse and public behavior

- `GET /api/sketches` returns saved-revision metadata and sorts by `saved_at`.
- `GET /api/sketches/:id` returns the saved revision by default.
- `GET /api/public/:slug` returns the saved revision.
- `/thumbnail` returns the canonical thumbnail.
- Autosave must not alter any response that drives a Browse card except that revision history later contains another recovery entry.

### Revision list response

Return camel-cased revision objects rather than adding more snake-case fields to the client contract:

```ts
{
  id: string;
  kind: "create" | "manual" | "autosave";
  action: RevisionAction;
  sourceRevisionId: string | null;
  trigger: RevisionTrigger | null;
  createdAt: string;
  createdByName: string;
  compiled: boolean;
  thumbnailUrl: string;
  saved: boolean;
}
```

Derive `saved` from `revision.id === sketch.saved_revision_id`. Do not store another boolean in the database.

## Realtime Collaboration

Primary file: `realtime/src/index.ts`.

This path must be updated in the same change. Leaving it on the old pointer semantics will reintroduce the bug for collaborative sketches.

### Room initialization

Initialize a new Durable Object document from `saved_revision_id`, not `current_revision_id`. Once Durable Object state exists, that live state remains authoritative for the active room.

### Periodic snapshots

Periodic room snapshots are recovery revisions:

- `kind = 'autosave'`
- `action = 'collaboration_snapshot'`
- `trigger = 'collaboration_periodic'`
- update `current_revision_id`
- do not update `saved_revision_id` or `saved_at`
- do not update the canonical thumbnail

Deduplicate against the newest revision content hash.

### Manual room snapshots

Clicking Save in a room creates:

- `kind = 'manual'`
- `action = 'collaboration_snapshot'`
- updates both revision pointers and `saved_at`
- clears `is_draft`

When a room changes from `editable_by = 'everyone'` to `only_me`, force a manual room snapshot before archiving the room. The archived sketch must open to the final shared state, not the last earlier save.

The Pages API call that requests this archive snapshot must pass the manual snapshot header explicitly.

## Client API Types

Primary file: `src/online.ts`.

- Rename `currentRevisionId` to `savedRevisionId`.
- Add `savedAt`.
- Add `RevisionAction` and `RevisionTrigger` unions.
- Update `SketchRevision` to the camel-cased server response.
- Update `saveRevision` to require a valid `kind` and `action`.
- Update `createSketch` with `action` and `sourceRevisionId`.
- Replace the thumbnail function signature with an object argument so canonical promotion cannot happen accidentally through positional arguments.

Do not add compatibility aliases for old client fields. Update all consumers so incorrect semantics fail at type checking.

## Local Working Draft

Primary files:

- `src/shaderlibrary/Main.ts`
- `src/shaderlibrary/editor/CodePanel.ts`
- `src/online.ts`

### Draft record

Consolidate online-sketch recovery around one versioned record per sketch:

```ts
interface OnlineDraft {
  version: 1;
  sketchId: string;
  basedOnRevisionId: string;
  shader: string;
  tweaks: TweaksFile;
  updatedAt: string;
}
```

Store it under `restofus_draft_<sketch-id>`. Add parsing that rejects malformed records, the wrong sketch ID, and unsupported versions.

The existing `shaderlibrary_drafts` store may remain for bundled/dev-server files, but online `shader.frag` must use the sketch-scoped `OnlineDraft`. Do not let two independent stores compete to restore an online shader.

Read the old `restofus_emergency_<id>` record once as a migration fallback. If valid, convert it to the new record using the loaded saved revision as `basedOnRevisionId`, then remove the old key. The old code currently ignores its stored shader; correct that during migration.

### Opening a sketch

For a normal editable, non-collaborative load:

1. Load the saved revision from the server.
2. Preserve that server shader and tweaks as the saved baseline.
3. Read the local draft.
4. If the draft is based on the same saved revision, overlay both draft shader and draft tweaks before launch.
5. Mark the editor and tweak state dirty relative to the saved baseline.

If the local draft references a different saved revision, do not silently overwrite either state. Show a recovery choice:

- `Recover local draft`
- `Discard local draft`

The minimum acceptable first implementation is a `window.confirm` with unambiguous text. Do not silently apply a stale draft.

Never apply a local draft when:

- an explicit historical revision is being previewed;
- the user is an anonymous public viewer;
- the sketch is collaborative.

### Writing a draft

After every successful compile, write the complete online draft locally. Tweak-only changes must also update the same complete record after the existing debounce.

Keep the saved baseline immutable until explicit Save or Restore succeeds. Updating the running shader source after compile must not update `loadedShaderSource` or `loadedTweaks`.

Show `draft autosaved locally` after the local write succeeds. A later server recovery upload may show `recovery copy saved`, but it must not clear dirty state.

### Server recovery scheduling

Do not create a permanent server revision for every compile.

Implement one recovery debounce per sketch:

- local draft: immediately after each successful compile;
- server recovery: 10 seconds after editing settles;
- periodic fallback: retain the existing 30-second check only while dirty;
- tweak changes: use the same queue and debounce rather than a separate revision stream;
- skip uploads when the content hash or serialized shader/tweaks equal the last uploaded recovery state;
- serialize recovery and manual saves through `runtimeRevisionQueue`.

If a server recovery upload fails, keep the local draft and dirty state. Do not report the sketch as saved.

### Successful Save

After the manual revision and canonical thumbnail both succeed:

- update the saved baseline to the submitted shader and tweaks;
- update the runtime saved revision ID;
- clear the online draft;
- clear editor and tweak dirty state;
- cancel pending recovery timers;
- remember the saved content as the last uploaded recovery content;
- show `saved`.

Do not clear the local draft before the server revision succeeds. Keeping it until the thumbnail succeeds is preferred so a partially completed save remains recoverable.

## Commands

### Save

Save submits the visible shader and tweaks as:

```ts
kind: "manual"
action: "save"
```

Save is the only ordinary editing command that promotes the working state to the canonical server version.

### Revert changes

Change `restoreSavedSketch` so it performs no server write.

Revert must:

1. Ask for confirmation.
2. Wait for or cancel pending local compile work safely.
3. Cancel pending recovery timers.
4. Clear the local draft.
5. Restore shader, tweaks, sketch settings, and screenshot state from the saved baseline.
6. Recompile the saved shader locally.
7. Clear dirty state.
8. Show `reverted to saved version`.

It must not:

- call `Online.saveRevision`;
- create a revision;
- update any server timestamp;
- update any thumbnail.

Recovery revisions remain in history after Revert.

### Restore historical revision

Add an explicit restore operation instead of treating revision navigation as restoration.

When previewing a historical revision, provide `Restore this version`. The operation submits the previewed shader and tweaks as:

```ts
kind: "manual"
action: "restore"
sourceRevisionId: previewedRevisionId
```

After success:

- promote the new revision as saved;
- update the canonical thumbnail;
- clear any local draft;
- remove `revision` from the URL;
- reopen or refresh the normal sketch state.

Never move `saved_revision_id` backward to the old row. Create a new revision containing the restored content.

### Save As

Save As copies the visible working state, including unsaved changes.

Call `createSketch` with:

```ts
action: "save_as"
sourceSketchId: currentSketchId
sourceRevisionId: loadedRevisionId
```

If the visible state includes a working draft, the new revision content is that draft even though `sourceRevisionId` identifies the baseline it was derived from.

The source sketch remains unchanged and retains its local draft. Navigate to the new sketch after creation.

### Fork

Fork also copies the visible state. Call `createSketch` with `action: "fork"` and the exact loaded source revision ID.

For an ordinary sketch with unsaved changes, label the action `fork current draft`. For a historical preview, label it `fork this version`.

Do not save or promote anything on the source sketch before forking.

### Create

A new blank sketch receives one canonical initial revision with:

```ts
kind: "create"
action: "create"
```

That revision is immediately the saved baseline and Revert target even while the sketch's separate `is_draft` publication flag remains true.

## Revision History UX

Primary files:

- `src/page/edit.html`
- `src/shaderlibrary/Main.ts`
- `src/page/css/layout.css`
- `src/page/css/components.css`

### Panel structure

Keep saved milestones prominent and group recovery autosaves separately.

The panel should render:

1. A working-draft summary when local unsaved work exists.
2. A `Saved versions` section.
3. A collapsed `Recovery autosaves` section grouped by local calendar day.

The draft summary should contain:

- `Working draft`
- last local draft time;
- `Based on saved version from <time>`;
- `Save now`;
- `Discard draft`.

Saved revision rows should show:

- thumbnail;
- date and time;
- creator;
- a human label derived from action;
- compile status;
- a strong `Current saved` badge on the revision whose `saved` field is true.

Action labels:

- `create` -> `Created`
- `save` -> `Saved`
- `restore` -> `Restored from an earlier version`
- `fork` -> `Created as a fork`
- `save_as` -> `Created with Save As`
- manual `collaboration_snapshot` -> `Saved collaboration snapshot`
- `autosave` -> `Recovery autosave`
- automatic `collaboration_snapshot` -> `Collaboration recovery autosave`

Recovery groups should be collapsed by default and use labels such as `Recovery autosaves — Today (12)`. Recovery rows should be visually quieter than saved rows.

### Preview behavior

Clicking a row opens the existing historical revision route. Make the preview state explicit in the editor header:

```text
Viewing revision from <date>
```

Provide:

- `Restore this version` for users who can manage the sketch;
- `Fork this version` for authenticated users;
- `Back to current saved version`.

Do not describe a historical preview as the current sketch and do not apply local drafts to it.

### Minimal styling

Reuse the existing revision row, thumbnail, button, panel, and details styles. Add only the classes needed for:

- saved/recovery section layout;
- current-saved badge;
- collapsed recovery groups;
- working-draft summary;
- historical-preview action area.

Follow the existing naming style and use existing variables. Do not add styles to `src/shaderlibrary/style.css`.

## Existing Behavior That Must Be Removed

- Autosave updating the canonical saved revision pointer.
- Autosave updating the canonical thumbnail.
- Autosave changing Browse ordering.
- Normal sketch loads defaulting to the newest autosave.
- `historical` being calculated against the newest autosave.
- Revert creating a manual revision.
- The emergency draft restoring tweaks while ignoring its shader.
- Two local draft stores independently deciding the online shader contents.
- The bare status message `autosaved`.
- Collaborative periodic snapshots becoming the canonical saved sketch.

## Suggested Implementation Order

Complete each phase before starting the next. Keep the code type-correct at phase boundaries.

### Phase 1: schema and server semantics

1. Add migration `0017_saved_revisions.sql` and backfills.
2. Extend server types.
3. Change create, revision insertion, ordinary load, public load, list sorting, and historical detection.
4. Split canonical and revision thumbnail writes.
5. Extend revision-list data.
6. Update `realtime/src/index.ts` in the same phase.

### Phase 2: client contracts

1. Update `src/online.ts` types and request functions.
2. Rename every client consumer from current revision to saved revision.
3. Update create, save, autosave, thumbnail, Save As, and Fork calls with explicit actions.

### Phase 3: working draft lifecycle

1. Add the versioned online draft record and legacy migration.
2. Load the saved baseline, then overlay a valid local draft.
3. Route online shader edits and tweaks through the one draft record.
4. Separate immediate local persistence from debounced server recovery.
5. Correct dirty-state calculation.
6. Make Save clear the draft only after success.
7. Make Revert entirely local and non-mutating on the server.

### Phase 4: restore, fork, and Save As

1. Add explicit Restore API usage.
2. Record source revision IDs.
3. Ensure Save As and Fork copy the visible state.
4. Add context-sensitive Fork labels.

### Phase 5: revision history UX

1. Adapt the revision list to the new response.
2. Separate saved versions from grouped recovery autosaves.
3. Add the current-saved marker.
4. Add draft summary and actions.
5. Add historical-preview actions.
6. Add minimal CSS in the required application stylesheets.

### Phase 6: cleanup

1. Remove obsolete emergency-draft writes after legacy read migration remains in place.
2. Remove old positional thumbnail calls.
3. Remove stale `currentRevisionId` client references.
4. Search the repository for every remaining `current_revision_id`; each use must explicitly mean newest revision for deduplication/recovery, never canonical content.
5. Search for every `updated_at` use in Browse and thumbnail caching and verify canonical content uses `saved_at`.

## Acceptance Scenarios

Do not consider the implementation complete until all scenarios are accounted for. Run them only when testing is explicitly requested.

### Unsaved compile and Browse

1. Open a saved sketch.
2. Change the shader and compile successfully.
3. Wait long enough for server recovery autosave.
4. Open or refresh Browse.

Expected:

- Browse shows the previously saved thumbnail.
- Browse ordering is unchanged by the autosave.
- Opening public/class view shows the saved shader.
- Revision history contains a recovery autosave.

### Reopen on the same browser

1. After the preceding edit, close or refresh the editor.
2. Open the same sketch normally.

Expected:

- The modified local shader and tweaks appear.
- Save and Revert are active.
- The UI says the work is a draft based on the saved version.
- The saved revision remains marked `Current saved` in history.

### Revert

1. Revert the recovered draft.

Expected:

- The saved shader, tweaks, and saved thumbnail state return.
- Dirty state clears.
- The local draft is removed.
- No revision is created.
- No server timestamp or Browse card changes.
- Earlier recovery revisions remain available in history.

### Save

1. Make another valid edit.
2. Click Save.

Expected:

- A manual `save` revision is created.
- It becomes `Current saved`.
- Browse and public loads now show it.
- The canonical thumbnail updates.
- The local draft clears.
- Autosave revisions remain grouped as recovery history.

### Restore

1. Preview an older saved or recovery revision.
2. Return without restoring.
3. Preview it again and choose Restore.

Expected:

- Preview alone changes no server state.
- Restore creates a new manual revision with `action = restore`.
- The new revision, not the old row, becomes `Current saved`.
- `sourceRevisionId` points to the previewed revision.

### Save As and Fork

1. Make an unsaved edit.
2. Use Save As.
3. Repeat from the source using Fork.

Expected:

- Each new sketch contains the visible unsaved edit.
- The source sketch's saved revision remains unchanged.
- The source local draft remains available when returning to it.
- Initial revision actions and source revision IDs are correct.
- Fork provenance remains intact.

### Cross-device recovery

1. Create a server recovery autosave on browser A.
2. Open the sketch normally on browser B.

Expected:

- Browser B opens the canonical saved revision.
- It does not silently open the recovery autosave.
- The recovery autosave is available through revision history.

### Collaboration

1. Edit a collaborative room and wait for a periodic snapshot.
2. Check Browse and public view.
3. Click Save in the room.
4. Change the sketch to `only_me` after another edit.

Expected:

- Periodic snapshots appear only as recovery history.
- Periodic snapshots do not change canonical Browse/public content.
- Manual Save promotes the shared state.
- Archiving the room promotes its final shared state with a manual collaboration snapshot.

### Failure handling

Verify behavior conceptually or manually for:

- local storage quota failure;
- recovery upload network failure;
- manual save network failure;
- thumbnail upload failure after revision creation;
- stale local draft based on an older saved revision;
- compile failure;
- duplicate autosave content;
- opening an explicit historical revision while a local draft exists.

In every failure case, preserve recoverable user work and never claim `saved` unless the canonical revision operation succeeded.

## Completion Checklist

- [ ] Migration adds and backfills saved revision semantics.
- [ ] Normal and public loads use `saved_revision_id`.
- [ ] Recovery autosaves never promote canonical state.
- [ ] Canonical and revision thumbnails are independent.
- [ ] Browse ordering ignores recovery autosaves.
- [ ] Same-browser local drafts restore automatically when based on the current saved revision.
- [ ] Stale local drafts require an explicit recovery choice.
- [ ] Save promotes and clears the working draft after success.
- [ ] Revert performs no server write.
- [ ] Restore creates a new manual revision with source metadata.
- [ ] Save As and Fork copy visible state and record their action/source revision.
- [ ] Collaborative periodic and manual snapshots follow the same distinction.
- [ ] Revision history marks the current saved version.
- [ ] Recovery autosaves are grouped and collapsed by default.
- [ ] Historical previews expose Restore, Fork, and Back actions.
- [ ] No application CSS was added outside `src/page/css/`.
- [ ] No code comments were added.
- [ ] No build, test, migration application, or deployment was run without an explicit request.
