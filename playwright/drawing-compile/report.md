# Drawing shader compile performance

Measured on local Pages at 127.0.0.1:8790, Chrome 157, NVIDIA RTX 3060, ANGLE D3D11, with KHR_parallel_shader_compile available. Built the current application before testing. The initial investigation below was followed by the implementation described at the end. No commits or deployments were made.

The fixture preserves the supplied shader's functions, expressions, constants, and annotations, with whitespace condensed. The exact variant retains the removed point-circle annotation, which is ignored. The current variant changes it to circle. Each variant uses six distinct edits to the active blend constant, discards the first result, and reports the median of five. Variant order reverses on alternate rounds. A random seed prevents repeating identical sources between runs. GPU work is drained before each trial. The normal startShaderRecompile editor path is used, with completion polled explicitly to exclude animation-frame scheduling. Timings exclude Monaco, editor debounce, network traffic, and display presentation.

## Editor recompile results

| Variant | Ready median | Blocking marker compile median |
| --- | ---: | ---: |
| Drawing annotations removed | 15.1 ms | 0 ms |
| Point annotations only | 86.8 ms | 70.7 ms |
| Supplied annotations, including ignored point-circle | 193.1 ms | 176.9 ms |
| All current annotations, using circle | 219.7 ms | 202.5 ms |
| Current annotations, loop reduced to one iteration | 199.3 ms | 183.6 ms |

There was one synchronous marker program compile per edit in every marker variant. The subsequent sample submission took about 0.4–0.5 ms; this is CPU submission time, not total GPU execution or readback latency. Main shader submission was about 0.2–0.3 ms. The completion callback compiles the marker program synchronously before editor completion, undoing the responsiveness benefit of asynchronous main-shader compilation.

Source generation is small by comparison: mean parse 0.016 ms, canonicalization 0.015 ms, instrumentation 0.038 ms over 1,000 warm runs in Node. These are CPU-only microbenchmarks, not browser editor timings.

## Diagnostic GLSL variants

These modifications exist only inside the benchmark compile wrapper. They are attribution experiments, not production implementations or full visual regression tests. Both preserve loop capture logic. The two-slot variant is valid for this fixture's maximum of two vertices; production must derive capacity from annotations and still support eight-point lines.

| Variant | Ready median | Blocking marker compile median |
| --- | ---: | ---: |
| Unmodified generated GLSL | 225.3 ms | 209.1 ms |
| Two position slots per marker instead of eight | 132.9 ms | 115.9 ms |
| Constant-index output selection | 190.8 ms | 174.3 ms |
| Both | 125.6 ms | 108.6 ms |

Combined, these reduce readiness time by 44% in this diagnostic run. Dynamic array access, initialization, and oversized position storage are significant compiler costs. Eight loop executions versus one cost much less than the overall marker infrastructure in this shader. Do not remove loop visualization as the first optimization.

## Changes ordered from easiest to more involved

1. Generate position storage sized to the largest actual vertex count, rather than eight for every annotation. Change initialization, write indexing, and output selection consistently; emit zero for unused output rows. This is a localized GLSL generator change with a measured 41% readiness reduction for this fixture. Retain the existing CPU readback format initially.
2. Generate constant-index output selection instead of dynamically indexing the value, metadata, and position arrays. The isolated diagnostic reduced readiness by 15%; combined with compact storage the total reduction was 44%. Source grows, so benchmark larger annotation counts before choosing a universal implementation.
3. Preserve sampler state across ordinary recompiles and reuse an unchanged generated marker program. clearDebugFunctionCache currently resets every sampler and discards its source key, program, and buffers after every main compile. Reuse can eliminate recompilation for some unchanged sources and Undo cases; normal meaningful shader edits still require recompilation. An LRU program cache needs a bounded GPU-memory budget and explicit ownership.
4. Give the main render program a source-equivalence check that ignores drawing annotations, while retaining original source locations for diagnostics. Currently only some literal-coordinate edits have a shortcut. Marker-only edits should update the marker program without rebuilding the main shader. This removes unnecessary work in that editing case; it does not remove the expensive marker compile.
5. Move marker compilation to the existing asynchronous shader compilation mechanism. Poll completion before querying compile/link status; retain the previous markers while pending, cancel stale results, and route failures through asynchronous error recovery. This is the most important responsiveness change: it removes the roughly 200 ms synchronous compiler wait from the UI thread on this machine, although compiler work still exists. Moving the same synchronous call to a timeout would only postpone the freeze.
6. Redesign capture storage around the selected annotation/vertex and reduce array writes or scalarize capture storage. This could substantially shrink generated shaders but affects loop instances, metadata, derivatives, multipass merging, and readback layout, so it needs broader regression coverage.

Additional error-path concern: invalid annotation expressions can trigger repeated synchronous compile attempts while offending captures are disabled. This was not exercised by the valid fixture, so no timing claim is made for that path. Preserve error isolation while preventing retry storms during typing.

## Reproduction

Use the local database and local authentication state only. Start the existing local Pages/realtime setup, then run from PowerShell:

```powershell
$env:CHROME_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:POINT_REPORT_DIR='playwright/drawing-compile/optimized'
node scripts/benchmark-drawing-compile.mjs
```

The benchmark creates and deletes its own disposable local sketch. All fixtures from the interrupted setup attempts were also removed. Historical raw samples are in editor/baseline.json and editor-diagnostics/baseline.json. The current benchmark measures the implemented asynchronous path; the earlier source-rewriting diagnostics were removed. The bundled headless Chromium used SwiftShader and substantially understated the hardware-driver compile delay; use the installed Chrome renderer recorded above for comparison. Results are specific to this browser, GPU, driver, and shader.

## Implemented optimizations and verification

Implemented compact vertex storage derived from actual annotation capacity, constant-index output selection, and asynchronous marker compilation using the existing asynchronous program creation mechanism. The fixed CPU readback layout still supports eight vertices and 64 loop occurrences. Marker status is checked only after parallel completion; browsers without the extension retain the synchronous fallback.

Marker samplers survive main-program recompiles so previous drawings can remain visible while a replacement compiles. New source cancels stale compilation; successful replacement releases the previous program and sample targets. Errors are isolated and retried across samples rather than in a synchronous retry loop. Removing annotations or resetting the sampler cancels pending work. Removed multipass stages release their samplers.

For the supplied shader with point-circle changed to circle:

| Measurement | Before | After |
| --- | ---: | ---: |
| Main shader ready | 219.7 ms | 16.9 ms |
| Main plus marker compilation ready | 219.7 ms | 135.0 ms |
| Blocking marker compile / asynchronous submission | 202.5 ms | 0.2 ms |
| Subsequent sampling call / maximum polling call per trial, median | 0.5 ms | 0.4 ms |

The last two rows describe CPU call duration, not total asynchronous compiler work. Final markers still need about 135 ms from the edit, but the main shader becomes ready earlier and marker compilation no longer stalls the editor for about 200 ms. Raw optimized results are in optimized/baseline.json.

Validation completed: production build, TypeScript checking, four focused compilation lifecycle/generator tests, 38 live loop scenarios in installed Chrome, the same 38 scenarios in bundled Chromium without the parallel extension, 216 rendered clipping checks, 28 geometry scenarios including isolated errors, and nine editor pinning/scrubbing/recovery scenarios. These were local disposable fixtures and were cleaned up. No collaborative scrubber test was run because this change does not concern collaboration.
