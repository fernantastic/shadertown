# Experimental GLSL IntelliSense

Enabled by default through the top-level `intellisense` setting in `public/features.json`. Set it to `false` and reload to disable it. An omitted setting defaults to `true`.

The module registers Monaco completion, signature-help, and hover providers. It runs the WebGL GLSL Editor language engine in a dedicated worker. `CodePanel.ts` loads the optional Monaco contributions before GLSL registration initializes Monaco services, then supplies the editor, sketch scope, and include resolver. Feature settings live in `public/features.json`; popup styles use the existing application stylesheets.

`index.ts` expands includes into a temporary analysis document and maps caret offsets into it. Open sketch models take precedence over stored include text. Analysis results are discarded when the document, includes, active model, or sketch changes. Worker errors and five-second timeouts resolve pending requests without changing shader source; the next request creates a new worker. Model changes and editor disposal terminate the worker.

`vendor/engine.js` contains bundled upstream parsing, scope/type analysis, built-ins, and providers from https://github.com/racz16/WebGL-GLSL-Editor at `5e487287fa9bcb306fd4f791ab4306cba98eb8f8`. The host shim and adapter entry are in `scripts/glsl-intellisense/`. Upstream source is not edited. The adapter masks multiline macro continuation bodies while preserving offsets, inserts temporary closing parentheses for unfinished-call signature queries, adds full function details to completion items, and exposes struct shapes for type and variable inspection. These changes apply only to analysis text, never to the editable shader. Licenses are retained alongside the bundle.

To regenerate the bundle, install project dependencies, put Java on PATH, and run `node scripts/vendor-glsl-intellisense.mjs`. The script checks out the pinned revision in a temporary directory and generates the ANTLR parser. `GLSL_UPSTREAM` can point to an existing disposable upstream checkout; regeneration checks out the pinned revision there. Normal app builds use the checked-in bundle and do not need Java, GitHub access, or parser generation.

## Local verification

Use the local D1 setup in the repository's AGENTS.md. Save local authentication to `playwright/.auth/intellisense-local.json`, start the local Pages backend and Vite frontend, then run `node scripts/verify-glsl-intellisense.mjs`. `BASE_URL` selects another localhost port. The script creates and removes a disposable local sketch, edits only that sketch, exercises visible Monaco popups, and writes screenshots/results to `playwright/intellisense/`.

## Prototype limits

- The upstream engine does not evaluate preprocessor conditionals or expand macros for semantic analysis. Both conditional branches can contribute symbols.
- Incomplete or malformed shaders can still defeat upstream recovery. This is language assistance, not a replacement for WebGL compilation.
- Includes are deduplicated during analysis, and only root-document caret positions are mapped. Missing includes contribute no symbols.
- Shared project include models outside the sketch scope fall back to the host's current include text.
- Analysis is reused while the expanded source is unchanged. Changes to the sketch or its includes trigger a full reparse; large include graphs need further profiling.
- Worker timeouts bound a request; no general hover-result cache or incremental parser integration is implemented.
- The prototype is tested as a single-editor feature. It rejects stale model results, but the specialized collaborative scrubber regression is outside this verification script.
