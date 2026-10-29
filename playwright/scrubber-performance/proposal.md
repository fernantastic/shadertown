# Scrubber responsiveness: measurements and proposal

## Scope and method

Benchmarked commit cd1a2c8 using the supplied SDF shader, with the removed point-circle annotation changed to circle. Compared the same shader with drawing annotations removed. Used local Pages at 127.0.0.1:8790, disposable local sketches and local authentication, installed Chrome 157, RTX 3060, ANGLE D3D11. No application source changed during this investigation; runtime overrides below were confined to disposable browser pages.

The benchmark clicks the actual Monaco numeric token, waits for the scrubber, closes through the editor caret, moves the actual slider, and closes through the popup. It records four no-op open/close pairs, a value change, rapid open/close, and a no-op annotation scrubber as a control. Each phase has a 650 ms observation interval after its action. CDP captures CPU time for script, style, and layout; PerformanceObserver records tasks over 50 ms; requestAnimationFrame records pacing and visible pinned-marker count. Calls to shader creation, synchronous compilation, marker sampling, and potentially blocking GL functions are timed. A separate CPU profile covers rapid open/close. Diagnostic flags and position overrides are applied only to this browser page.

Raw data: detailed/baseline.json, controls/baseline.json, profile/baseline.json, no-error-poll/baseline.json. CPU profiles: profile/rapid-true.cpuprofile and no-error-poll/rapid-true.cpuprofile. The first setup attempts failed before measurements because editor search highlights do not scroll to a result until Enter; that setup was corrected. All disposable sketches, including failed attempts, were removed through their finally blocks.

## Findings

### Opening and closing do unnecessary shader work

Every ordinary no-op opening launches one main and one marker program compilation. Every no-op closing launches both again. Thus clicking a number and clicking away launches four compilations with markers enabled, even though the document and final picture do not change. Slider movement after the preview is ready launches zero compilations.

The annotation literal control, circle(pp) .2, launches zero compilations on no-op open/close because it already uses the constant-edit path. Its 26 pinned drawings remain visible throughout.

The calls submitting compilation remain around 0.0–0.2 ms. That does not make the whole pipeline free: compilation still competes for driver/GPU resources, and later synchronous GL calls can wait on that work.

### The remaining synchronous diagnostic can stall the editor

Rapid open/close reproduced 91 ms and 107 ms long tasks in unprofiled runs. In the CPU-profiled run the long task was 120 ms; native getError accounted for approximately 118 ms over the sampled rapid-interaction interval, under ShaderCanvas.pollGlError.

Main.ts enables debugCheckGlError for ordinary editing, and calls pollGlError once per frame. This is enabled in the regular editor, despite comments calling it dev-only. gl.getError can synchronize with outstanding driver work, undermining asynchronous compilation.

With error polling disabled in the browser-only control, rapid open/close produced no task over 50 ms. However, the maximum frame gap was still 85 ms. Removing this poll is necessary but does not by itself guarantee smooth compositor/GPU pacing. Do not describe the entire interaction as fixed by moving compilation off the synchronous path alone.

### Overlay positioning is expensive even with no interaction

In comparable idle observation windows:

| Browser-only condition | Style recalculation CPU | Layout CPU | p95 frame gap |
| --- | ---: | ---: | ---: |
| No drawing annotations | 6 ms | 2 ms | 6.2 ms |
| 26 pinned drawings, normal sampling and positioning | 368 ms | 65 ms | 12.2 ms |
| Same drawings, reuse samples without new GPU requests | 403 ms | 72 ms | 12.2 ms |
| Reuse samples and suppress repeated marker-position keyframe writes | 81 ms | 77 ms | 6.2 ms |

These are aggregate CPU costs over an observation window, not a single blocking task. Suppressing repeated position writes reduced style work by 80% relative to the cached-sample control. This diagnostic is valid only for the stationary scene; it is not a production solution for moving markers.

The rapid-interaction CPU profile additionally attributed about 453 ms inclusive to PointOverlay.show, including about 392 ms inside getBoundingClientRect. The source repeatedly changes SVG attributes and position keyframes, then measures label bounds for each overlay, including shapes whose labels are hidden. This creates avoidable style invalidation and repeated forced layout. Sampling alone is not the principal steady CPU cost in this fixture.

### The flicker is an incomplete sample handoff

Every no-op open/close with markers reproduced 26 -> 0 -> 5 -> 26 visible drawings. In the control run it took approximately 42–73 ms to return from the first missing-marker frame to all 26 markers; another detailed run reached about 79 ms.

The last implementation retains the old drawings while compilation is pending, but successful program replacement releases all sample targets. The replacement initially has no readback, so PointProbe hides overlays. Its first readback contains only the last execution of each annotation; loop history is allocated and sampled later, causing the intermediate five-marker state. Retention needs to cover sampling and loop-history warmup, not just compilation.

## Recommended implementation order

1. Make per-frame GL error polling explicitly opt-in diagnostics. Keep shader compile/link error reporting and context-loss handling. Tests can check GL errors at controlled settled points. Merely moving getError into another frame or a timeout can still block; default interactive rendering should avoid this synchronous diagnostic query. Also audit other status/uniform/readback queries so none accidentally query an unfinished candidate program.

2. Make overlay updates conditional and batch layout. Cache the last rendered SVG attributes, geometry, text, visibility, and positions. Do not reset identical keyframes. Do not measure or position hidden value popups or origin dots for circle/line/ray. Cache label dimensions and invalidate on actual size/content/font/layout changes; a ResizeObserver can supply dimensions without per-overlay synchronous measurement. Separate geometry/text writes, required measurements, and final position writes so one frame does not alternate forced layout for every marker. Update geometry on fresh samples or presentation changes; keep cursor placement responsive to pointer movement. Preserve time-dependent expressions and dynamic loop-instance counts.

3. Extend marker replacement into a complete program-and-sample handoff. Keep the old displayed result while the new program compiles and its first valid readback arrives. Warm loop-history capture before replacing a multi-instance display. Associate samples with stage, document revision, program generation, resolution, and annotation identity so old data cannot be interpreted under a new layout. Commit the new sample set together. An incomplete sample must not be confused with a valid result containing zero executions: once a completed sample proves zero executions, remove the old drawing. Newer source cancels stale candidates, and explicit annotation removal clears its overlays immediately.

4. Open the scrubber without compiling. Read its initial value and create the controls immediately. Start a preview only on the first actual value change. Store the latest requested value while preparation is pending, coalesce subsequent changes, and keep the current render bundle valid. A no-op close should only dismiss the popup. This removes all four compilations from the user's click-and-click-away case.

5. Remove the ordinary literal-preview compile on close using an explicit render-session abstraction. The editor document remains authoritative; the live program may be derived from that document by replacing one literal with a temporary uniform. On close, leave that equivalent program running and release the scrubber's editing ownership. On the next actual edit, build from canonical document source. Do not simply suppress the current recompile call: the code currently shares fragSource/resolvedSource with preview source, so source ownership, uniforms, saving, and cancellation must be separated first.

The first three changes address current stalls and flicker across all drawing features. The fourth removes work from ordinary clicks. The fifth is a larger lifecycle change and should follow the earlier changes with dedicated regression coverage.

## Required lifecycle rules

- Represent a preview session by document/file identity, base revision, target range and type, generation, and latest requested value. Compile candidates are immutable snapshots. New source, new target, Undo/Redo, or sketch changes invalidate stale candidates.
- Initialize candidate preview uniforms before the first draw and first marker sample. Avoid briefly exposing a new program with zero/default or another session's values. Reusing the same GLSL uniform name is safe only when writes are routed to the correct program/session.
- Keep at most the active bundle and a bounded candidate/rollback bundle. Dispose superseded programs, shaders, fences, readback buffers, and observers. Cancellation must not release resources still used by the displayed bundle.
- Keep canonical document sources separate from derived render sources. Save, export, revisions, and collaboration must use document text, never the generated preview uniform source. Closing must release quiet-edit ownership even if its derived program remains active.
- Do not retain a preview blindly for computed identifiers, built-in overrides, or operations whose effects are meant to disappear on close. Restore a retained canonical bundle or schedule a validated canonical replacement. Existing persistent uniforms should continue to update directly without compilation. Compile-time literals must keep their existing debounced source-edit path.
- Handle main, second-pass, and pass-chain programs as a coherent candidate bundle. Existing second-pass and chain compilation still have synchronous paths; literal previews must not silently route through those paths if a general responsiveness guarantee is claimed.
- Preserve the last successful render on errors. Report genuine shader errors; do not hide invalid document edits behind a retained preview. Rebase or cancel an open interaction when the target is edited or deleted, including collaborator changes.

## Acceptance gates before merging an implementation

- No-op ordinary literal open/close: zero main or marker compiles, zero sample-target resets, no marker-count transitions, and no temporary preview text in saved/exported source.
- Changing a runtime literal: at most one candidate main/marker compile per target/revision; slider updates compile zero times after readiness. Closing an ordinary retained literal preview compiles zero times.
- First replacement sample: no 26 -> 0 -> 5 -> 26 transition. Verify valid zero-iteration loops still remove their shapes and changed loop lengths converge correctly.
- On this hardware/fixture, p95 frame gaps at or below 16.7 ms and no task above 50 ms during repeated normal and rapid interactions. Record input-to-popup and input-to-render separately: lazy compilation improves popup responsiveness but the first changed image still waits for compilation/sampling. Include cold and warm cases and a more constrained CPU/browser configuration.
- Cover rapid target switching, close-before-ready, Escape, Undo/Redo, failed main/marker compilation, edited/deleted targets, saving/exporting while a preview is retained, include edits, existing uniforms, vector scrubbing, computed identifiers, compile-time constants, DPR/resizing, multipass, and pass chains.
- Run the isolated collaboration scrubber regression when implementing these lifecycle changes, including a remote compile error while a local scrubber is open. It was not run as part of this performance-only investigation.

## Reproduction

With local Pages/realtime and local authentication already running:

```powershell
node scripts/benchmark-scrubber.mjs
$env:MARKERS_ONLY='1'
$env:SCRUB_REPORT_DIR='playwright/scrubber-performance/no-error-poll'
$env:DISABLE_GL_ERROR_POLL='1'
node scripts/benchmark-scrubber.mjs
Remove-Item Env:MARKERS_ONLY
Remove-Item Env:SCRUB_REPORT_DIR
Remove-Item Env:DISABLE_GL_ERROR_POLL
```

The script uses installed Chrome by default and allows CHROME_PATH and BASE_URL overrides. BASE_URL must be local. Browser pages and disposable sketches are closed/deleted in finally blocks. No application changes, build, commit, push, or deployment were performed for this proposal.
