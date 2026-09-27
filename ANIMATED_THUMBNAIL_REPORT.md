# Animated Thumbnail Report

## Objective

Provide an animated thumbnail when a sketch link is shared to services such as Discord, while keeping application-server load, storage use, network transfer, and work performed on students' devices low.

The recommended design is to preserve the existing static thumbnail and generate a separate, small animated WebP asynchronously using an external rendering worker.

## Existing share-preview flow

The application currently uses this flow:

1. The browser captures a 360 × 468 JPEG thumbnail.
2. The thumbnail is uploaded when the sketch is saved.
3. The image and its MIME type are stored in the sketch row in D1.
4. `/api/previews/:id/thumbnail` serves the image publicly, independently of whether the sketch has a public view-only link.
5. `/sketch/:id` adds that public image URL to `og:image` and `twitter:image` metadata.
6. The public thumbnail response uses a five-minute public cache lifetime.

The relevant implementation is primarily in:

- `functions/sketch/[id].ts`
- `functions/api/[[path]].ts`
- `src/shaderlibrary/Main.ts`
- `src/shaderlibrary/capture/capture.ts`
- `src/online.ts`

The existing video exporter is deterministic and frame-stepped. It sets the shader clock for each frame, seeks active timelines by normalized progress, renders the frame, and then encodes it. This is a strong foundation for an animated-thumbnail renderer because it does not depend on real-time playback or the performance of the rendering device.

## Why use animated WebP

Animated WebP provides substantially better compression and color reproduction than GIF for shader imagery. It also supports looping and full-color frames without GIF's 256-color palette restriction.

Discord supports animated WebP in its image infrastructure, including images handled as embeds. Other Open Graph consumers are not guaranteed to animate the image. Some may display only the first frame, cache an older scrape, or reject the animation and require a conventional still image.

For that reason:

- The first animation frame must also work as a good standalone thumbnail.
- The existing JPEG must remain available as a fallback.
- Failure to generate an animation must never prevent a sketch from being saved or shared.

Reference: [Modern Image Formats at Discord](https://discord.com/blog/modern-image-formats-at-discord-supporting-webp-and-avif)

## Keep the animation separate from the normal thumbnail

The animated WebP should not replace the canonical JPEG everywhere in the application.

The static thumbnail should continue to be used for:

- Gallery cards
- Revision history
- Loading screens
- Exported sketch packages
- Fallback share metadata

The animated WebP should be used only for share embeds and any future location where animation is explicitly desirable.

This prevents all application thumbnails from animating, avoids repeated downloads in thumbnail grids, and keeps the interface visually calm.

Conceptually, the two assets are:

```text
Static thumbnail
  → galleries, revisions, loading screens, fallback embed

Animated share preview
  → public preview endpoint
  → Open Graph image when ready
```

## Why an external renderer is preferable

Animated WebP cannot be produced with `canvas.toBlob("image/webp")`; that browser API only produces a still WebP. An animated WebP requires a multi-frame encoder such as libwebp compiled to WebAssembly or an equivalent media tool.

Encoding in the student's browser is possible, but it would:

- Consume CPU and memory on the student's device.
- Make save duration depend on the device.
- Produce inconsistent results across browser and hardware combinations.
- Require the editor to remain open until generation and upload finish.
- Make it tempting to regenerate previews too frequently.

The better long-term design is an asynchronous external renderer. The editor saves normally and schedules preview generation as background work.

## Recommended architecture

```text
Sketch saved or preview requested
    ↓
enqueue { sketch ID, revision/version }
    ↓
background rendering consumer
    ↓
load sketch in headless Chromium
    ↓
render deterministic frames
    ↓
encode animated WebP
    ↓
store immutable asset in R2
    ↓
record preview version and status in D1
    ↓
share metadata points to the completed asset
```

The save request should return without waiting for rendering. While the animated preview is pending or failed, the share page should continue to advertise the existing JPEG.

### Proposed Cloudflare components

- Cloudflare Queues for background-job delivery and retries.
- Cloudflare Browser Run for remotely controlled headless Chromium.
- A rendering-only page that loads the application's shader runtime.
- A WebAssembly animated-WebP encoder running inside the remote browser page.
- R2 for finished animated assets.
- D1 for preview status, version, timestamps, size, and errors.

Cloudflare Browser Run provides headless Chrome and integrates with Workers, Queues, and Durable Objects: [Browser Run overview](https://developers.cloudflare.com/browser-run/)

### Rendering-only route

The remote browser should load a protected route similar to:

```text
/internal/render-preview/:sketchId?version=...&token=...
```

This route should not load the editor interface. It should load only what is required to:

1. Retrieve the specified immutable sketch revision.
2. Initialize the shader canvas and required assets.
3. Set the thumbnail framing and resolution.
4. Step through a defined shader-time or timeline range.
5. Render a fixed number of frames deterministically.
6. Encode the frames as animated WebP.
7. Upload or return the finished file.

The route must require a short-lived signed token or another service-to-service authorization mechanism. A user must not be able to use it as an unrestricted browser-rendering proxy.

### Encode inside the remote browser

The recommended place to encode is inside the Browser Run page. The remote browser already owns the canvas and pixel data, so it can pass frames directly to a WebAssembly encoder.

This avoids transferring raw frames between services. At 360 × 468 with four color bytes per pixel, one uncompressed frame is approximately 674 KB. Thirty-six frames would be approximately 24 MB before encoding.

Sending that raw data to a separate Worker would add unnecessary memory pressure and transfer overhead.

The rendering worker should receive only the finished WebP, its byte size, dimensions, and generation result.

## Why a normal Worker is insufficient by itself

A normal Cloudflare Worker does not provide the application's DOM, WebGL canvas, or browser shader runtime. It could run a WebAssembly encoder after receiving pixels, but another environment would still need to render those pixels.

Workers also have a 128 MB memory limit. Paid Workers can be configured for up to five minutes of CPU time, but combining shader emulation, frame storage, and image encoding in a normal Worker would be needlessly fragile.

Reference: [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

Browser Run supplies the browser environment. Shader compatibility must still be prototyped because headless Chromium's WebGL implementation may differ from students' machines. A demanding shader, unsupported extension, asset-loading failure, or rendering timeout should mark the animation as failed and retain the static fallback.

## Queue behavior

The queued message should be small and identify an immutable input:

```json
{
  "sketchId": "abc",
  "revisionId": "xyz",
  "previewVersion": 14
}
```

The consumer should:

- Verify that the job's preview version is still current before rendering.
- Exit successfully when a newer version has superseded the job.
- Retry transient browser, storage, and network failures.
- Avoid retrying permanent shader compilation errors indefinitely.
- Use low initial concurrency, such as one or two rendering jobs.
- Record a concise failure state for diagnostics.
- Close the remote browser in a `finally` path so unused sessions do not continue accruing time.

Cloudflare Queue consumers can run for up to 15 minutes of wall time. Paid Workers can configure queue-consumer CPU time up to five minutes. Reference: [Cloudflare Queues limits](https://developers.cloudflare.com/queues/platform/limits/)

## When to generate a preview

Animated previews should not be generated during every autosave or collaborative edit.

Good generation triggers are:

- A manual save that changes shader or tweak content.
- An explicit “refresh share preview” action.
- Creation of the first public/share link, if no animation exists.
- An intentional publish action, if the application later gains one.

Changes that should not normally trigger rendering include:

- Title changes
- Note or category changes
- Permission changes
- Public-link rotation when sketch content is unchanged
- Every collaborative keystroke
- Periodic autosaves

One useful policy is to generate on manual save only when a public share preview already exists. The first public-link creation would create the initial animation. This avoids rendering animations for sketches that are never shared externally.

## Duration and frame-selection policy

The system needs to distinguish two lengths:

1. Shader-time span: the range of `u_time` or timeline state sampled.
2. Playback duration: how long the WebP takes to play.

These do not need to be equal.

For an ordinary time-driven shader, the renderer can sample a complete `0 → 2π` shader-time span while playing those frames over approximately three seconds:

```text
Shader time:   0 → 2π
Preview time:  0 → 3 seconds
```

This captures a common full sine/cosine cycle without requiring a 6.283-second output file.

For sketches with active timelines:

- Sample one complete normalized cycle of the longest active timeline.
- Apply every active timeline at the same normalized progress used by the current video exporter.
- Compress the complete cycle into the fixed preview playback duration.
- Preserve a naturally short duration when shortening it further would make it unreadable.

For sketches that do not loop cleanly, the simplest initial behavior is to accept the final-to-first jump. A short end-to-start crossfade or a user-selected preview range can be considered later if real examples demonstrate a need.

## Recommended media budget

The animation should use a fixed budget rather than inherit arbitrary video-export settings.

| Setting | Initial recommendation |
|---|---:|
| Dimensions | 320 × 416 or existing 360 × 468 |
| Playback duration | 3 seconds |
| Frame rate | 12 fps |
| Frame count | 36 |
| Loop count | Infinite |
| Initial quality range | Approximately 55–65 |
| Target file size | 500–750 KB |
| Hard maximum | 1 MB |

Twelve frames per second should be adequate for a small shader preview. Moving from 12 fps to 24 fps roughly doubles the number of frames and encoding work without providing twice the perceived quality at thumbnail size.

Rapid full-frame noise can compress poorly even at modest dimensions. The encoder should enforce the byte budget adaptively:

1. Encode at the preferred dimensions, frame rate, and quality.
2. Reduce quality within an acceptable range.
3. Reduce frame rate if necessary.
4. Reduce dimensions as a final attempt.
5. If the output still exceeds the hard limit, mark generation as failed and use the JPEG.

## Storage

### D1-only option

The existing endpoint already accepts `image/webp`, and the canonical thumbnail upload is limited by the application to 1 MB. D1 currently limits a BLOB or complete row to 2 MB.

An initial prototype could add columns such as:

```text
share_preview
share_preview_type
share_preview_version
share_preview_generated_at
```

This is simple but makes D1 responsible for generated media storage and delivery.

Reference: [Cloudflare D1 limits](https://developers.cloudflare.com/d1/platform/limits/)

### Recommended R2 option

For the production design, store animations using immutable, versioned R2 keys:

```text
share-previews/{sketchId}/{previewVersion}.webp
```

D1 should store only metadata such as:

```text
preview_version
preview_status
preview_generated_at
preview_size
preview_error
preview_object_key
```

Possible statuses are:

```text
none
pending
rendering
ready
failed
```

Versioned object keys allow long-lived caching without serving stale bytes under an unchanged URL. Old preview objects can be deleted after a retention window or whenever a sufficiently new successful version is established.

## Caching and Open Graph metadata

The animated asset should have a versioned public URL, for example:

```text
/api/previews/abc/animation.webp?v=14
```

or an equivalent public R2/custom-domain URL.

The asset can then use a long cache lifetime and `immutable`, because a content change produces a new URL. The HTML share page should continue using a shorter cache policy so it can begin advertising the new asset after rendering completes.

When an animated preview is ready, the share page should emit metadata equivalent to:

```html
<meta property="og:image" content="https://example/.../animation.webp?v=14">
<meta property="og:image:type" content="image/webp">
<meta property="og:image:width" content="360">
<meta property="og:image:height" content="468">
```

If the preview is pending, failed, missing, or oversized, the metadata should use the existing JPEG URL.

Discord and other social platforms can cache the HTML scrape independently of the image. A versioned asset URL prevents stale image bytes after a re-scrape, but it cannot force a third-party platform to re-scrape the original page immediately.

Cloudflare honors public cache directives, and WebP is one of its normally cacheable file extensions. References:

- [Cloudflare default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)
- [Cloudflare CDN-Cache-Control](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/)

## Storage and traffic implications

At a 750 KB target size:

| Animated previews | Approximate stored data |
|---:|---:|
| 100 | 75 MB |
| 1,000 | 750 MB |
| 5,000 | 3.75 GB |

These totals assume one retained animation per sketch. Keeping every generated version would increase storage proportionally, so old versions need a cleanup policy.

Request-time application pressure remains low:

- No shader execution occurs in the share request.
- No image encoding occurs in the share request.
- The share page performs a small metadata lookup.
- The image is delivered as a completed cacheable object.
- Discord generally fetches and processes the asset through its own media infrastructure instead of every viewer requesting the origin independently.

D1 pricing is based on row operations and stored data and does not add D1 data-transfer charges. Reference: [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

## Browser Run cost estimate

Cloudflare currently provides:

- Workers Free: 10 browser minutes per day.
- Workers Paid: 10 browser hours per month included.
- Additional browser time: $0.09 per hour.

Reference: [Browser Run pricing](https://developers.cloudflare.com/browser-run/pricing/)

If a preview consumes ten seconds of browser time:

| Preview jobs | Approximate browser time |
|---:|---:|
| 100 | 17 minutes |
| 1,000 | 2.8 hours |
| 10,000 | 27.8 hours |

The more important cost control is avoiding redundant jobs. Deduplication, version checks, explicit generation triggers, and low concurrency are more valuable than trying to reduce a correctly scheduled job by a fraction of a second.

Browser sessions should be reused cautiously if generation volume becomes high. Reuse reduces browser startup time, but shader pages can be memory-heavy, so the safe number of pages per session should be measured.

Reference: [Browser Run limits](https://developers.cloudflare.com/browser-run/limits/)

## Alternative external-renderer options

### Browser Run with in-browser encoding

This is the recommended first implementation.

Advantages:

- Reuses the actual application renderer.
- Keeps raw pixels inside the browser process.
- Requires no infrastructure outside Cloudflare.
- Supports asynchronous retries and controlled concurrency.
- Has low estimated usage cost.

Risks:

- WebGL compatibility requires validation.
- A WebAssembly WebP encoder must be added to the rendering bundle.
- Browser/session cleanup and timeouts must be handled carefully.

### Browser Run for frames and Worker for encoding

This separates rendering and encoding but transfers large raw frame sets and puts encoding pressure on the Worker's 128 MB memory limit. It is not recommended.

### Container with Chromium and FFmpeg/libwebp

A Cloudflare Container or a small service on another provider could run Chromium plus FFmpeg or libwebp.

Advantages:

- Full Linux runtime and filesystem.
- Mature media tooling.
- Straightforward support for WebP, animated AVIF, MP4, WebM, and GIF.
- Greater control over browser flags and software rendering.

Disadvantages:

- More deployment and operational complexity.
- Container startup and lifecycle management.
- More infrastructure than is likely necessary for the first version.

Cloudflare Containers are intended for full runtimes and resource-intensive applications: [Cloudflare Containers overview](https://developers.cloudflare.com/containers/)

A container is the preferred fallback if Browser Run cannot render the application's shaders reliably.

## Failure and security requirements

The system should be designed so animated-preview generation is optional and isolated.

Required behavior:

- Saving a sketch succeeds even when preview generation fails.
- The existing JPEG is always the fallback.
- Jobs use an immutable revision or content version.
- Superseded jobs do not overwrite newer previews.
- Rendering routes require service authentication.
- External texture requests follow an explicit allowlist or safe policy.
- Rendering and encoding have time, frame-count, resolution, and output-size limits.
- Failed shaders cannot create endless queue retries.
- Browser sessions close on success, error, or timeout.
- Uploaded files are validated as WebP and checked against the size limit.
- Public preview endpoints do not expose private sketch source or authorization tokens.

## Suggested implementation sequence

### Phase 1: Rendering prototype

1. Add a local rendering-only page that loads a saved revision.
2. Reuse the existing capture clock and normalized timeline stepping.
3. Integrate a WebAssembly animated-WebP encoder.
4. Generate a 36-frame, three-second preview locally.
5. Measure encoding time and output size across representative shaders.

### Phase 2: Remote compatibility prototype

1. Run the rendering page through Browser Run.
2. Test simple, multipass, texture-heavy, noisy, timeline, and slow shaders.
3. Compare output with the normal browser renderer.
4. Establish timeouts and a reliable failure signal.

### Phase 3: Background pipeline

1. Add preview status and version metadata to D1.
2. Add the Queue producer and consumer.
3. Protect the rendering-only route.
4. Store completed assets in R2 under immutable keys.
5. Deduplicate superseded jobs.

### Phase 4: Share integration

1. Add a public animated-preview endpoint or public R2 delivery URL.
2. Emit the animated WebP in Open Graph metadata when status is `ready`.
3. Retain the JPEG fallback in every other state.
4. Add explicit image type and dimensions.
5. Verify Discord behavior and caching with real shared links.

### Phase 5: Operational controls

1. Add metrics for render duration, failure reason, output size, and queue age.
2. Add cleanup for old R2 preview versions.
3. Add a manual regeneration action if needed.
4. Adjust quality, frame rate, and concurrency using observed results.

## Recommendation

Use this production design:

```text
Cloudflare Queue
    → Browser Run
    → deterministic application renderer
    → in-browser WebAssembly animated-WebP encoder
    → versioned R2 object
    → D1 status and object metadata
    → Open Graph animation with JPEG fallback
```

Start with a three-second, 12 fps, 320 × 416 or 360 × 468 animation, sample either `0 → 2π` shader time or one full normalized timeline cycle, target 500–750 KB, and enforce a 1 MB maximum.

This design removes rendering work from students' devices, avoids expensive work during share requests, preserves the current reliable static-thumbnail path, and can later expand to other preview formats without changing the editor's save behavior.
