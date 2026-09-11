// Shared by the point vertex + fragment shaders. ParticleSystem prepends this
// to BOTH stages; the points material additionally prepends three_common.frag
// (packDepthToRGBA / rotateUv) to the fragment stage.
//
// Everything here is stage-agnostic: only uniforms, varyings, and helpers that
// avoid stage-only built-ins (gl_PointCoord, projectionMatrix, attributes,
// fwidth, discard), so it compiles unchanged in the vertex and fragment
// shaders.  Fragment-only helpers (getPointAlpha / getPointCoverage) live in
// particles_frag_only.frag and are prepended ONLY to the fragment stage.

// First pass outputs (zero-copy views of the ShaderCanvas FBO attachments).
uniform sampler2D u_pass_color; // first pass colour
uniform sampler2D u_pass_depth; // first pass data: .r = depth/distance, .g = hit type

// Size / projection.
uniform float u_far_clip;
uniform float u_size;
uniform float u_viewport_height;
uniform float u_pixel_scale;
uniform float u_distance_shrink; // 0 = constant screen size, 1 = full perspective
uniform float u_size_var; // 0 = fully random in [0, u_size] .. 1 = always u_size (scaled by aRand)
uniform float u_opacity_var; // 0 = fully random in [0, u_opacity] .. 1 = always u_opacity (scaled by aRand)

// Lifetime + per-particle variation.
uniform float u_time;
uniform float u_fade; // 0..0.5 fade-in / fade-out fraction of the lifetime
uniform float u_lifetime; // total lifetime period in seconds
uniform float u_brightness_var; // 0 = fully random in [0, u_brightness] .. 1 = always u_brightness (scaled by aRand)
uniform float u_lifetime_var; // 0 = fully random in [0, u_lifetime] .. 1 = always u_lifetime (scaled by aPhase)

// Sprite + colour.
uniform sampler2D u_map;
uniform float u_use_map;
uniform float u_alpha_clip;
uniform float u_alpha_only; // 1 = use sprite alpha for coverage (black sprites)
uniform vec4 u_map_rect; // content bbox (minU, minV, sizeU, sizeV) of the sprite
uniform vec3 u_color;
uniform vec3 u_color_from;
uniform vec3 u_color_to;
uniform float u_opacity;
uniform float u_brightness; // base brightness multiplier for this splat system

// Shared varyings (written in the vertex stage, read in the fragment stage).
// vColor is the per-particle colour the vertex stage stores for the fragment
// stage — surface colour for splats, or plain white for free particles.
varying float vDepth;
varying float vBrightness;
varying float vLifeAlpha;
varying float vRotation;
varying float vOpacityScale;
varying vec3 vColor;

//
// Fragment-only helpers (getPointAlpha / getPointCoverage) are in
// particles_frag_only.frag — they use fwidth / discard and must NOT be
// prepended to the vertex stage.



// Rotate a point-coordinate UV (0..1) around its centre by `angle` radians.
vec2 rotateUv(vec2 uv, float angle) {
    vec2 c = uv - 0.5;
    float s = sin(angle);
    float ca = cos(angle);
    return vec2(ca * c.x - s * c.y, s * c.x + ca * c.y) + 0.5;
}

// Rotate + zoom the quad into the sprite's content bbox so the mark fills
// the splat regardless of padding (uniform on-screen size), then sample.
vec2 getRotatedAndScaledUV(vec2 pointCoord)
{
    vec2 uv = rotateUv(pointCoord, vRotation);
    uv = u_map_rect.xy + uv * u_map_rect.zw;
    return uv;
}

// Looping lifetime: fade in over `u_fade`, stay opaque, fade out over `u_fade`.
// u_fade == 0 → always opaque; u_fade == 0.5 → triangular (no opaque plateau).
// `u_lifetime` is the max period; `u_lifetime_var` (0..1) is how far each
// particle's period is pulled down from it — 0 randomizes fully between 0 and
// the max, 1 pins every particle to the max (see splatBrightness).
float splatLifeAlpha(float phase) {
  float fade = clamp(u_fade, 0.0, 0.5);
  if (fade < 1e-4) return 1.0;
  float lifetime = u_lifetime * max(0.01, mix(u_lifetime_var, 1.0, phase));
  float p = fract(u_time / max(lifetime, 0.001) + phase);
  float fadeIn = smoothstep(0.0, fade, p);
  float fadeOut = 1.0 - smoothstep(1.0 - fade, 1.0, p);
  return min(fadeIn, fadeOut);
}

// Per-particle fraction of `u_brightness` (the max; applied where callers
// composite it — some bake it into vBrightness directly, others multiply it
// in afterward alongside colour). `u_brightness_var` (0..1) is how far each
// particle is pulled down from the max — 0 randomizes fully between 0 and the
// max, 1 pins every particle to the max (e.g. var 0.5, max 5 → randomizes
// between 2.5 and 5).
float splatBrightness(float rand) {
  return mix(u_brightness_var, 1.0, rand);
}

// Per-particle fraction of the size already computed from `u_size` (see
// splatPointSize) — same 0..1 variation rule as splatBrightness.
float splatSizeScale(float rand) {
  return mix(u_size_var, 1.0, rand);
}

// Per-particle fraction of `u_opacity` (applied where alpha is composited) —
// same 0..1 variation rule as splatBrightness.
float splatOpacityScale(float rand) {
  return mix(u_opacity_var, 1.0, rand);
}

// ── First pass reads (data: .r = normalised depth/distance, .g = hit type) ──
vec3 passColor(vec2 uv) {
  return texture(u_pass_color, uv).rgb;
}
float passHitType(vec2 uv) {
  return texture(u_pass_depth, uv).g;
}
float passDistance(vec2 uv) {
  return texture(u_pass_depth, uv).r;
}

// ── Position from the depth pass ──
// View-space ray through a screen UV, given the projection's diagonal terms
// (pass projectionMatrix[0][0] / [1][1] from the vertex stage).
vec3 splatViewRay(vec2 uv, float proj00, float proj11) {
  vec2 ndc = uv * 2.0 - 1.0;
  return normalize(vec3(ndc.x / proj00, ndc.y / proj11, -1.0));
}

// View-space position of a splat at normalised depth `normDepth` along its ray.
// length(result)/u_far_clip == normDepth, so the packed geo depth it writes lines
// up with the first pass and the second-pass composite occludes it correctly.
vec3 splatViewPos(vec2 uv, float proj00, float proj11, float normDepth) {
  return splatViewRay(uv, proj00, proj11) * (normDepth * u_far_clip);
}

// ── Size attenuation ──
// gl_PointSize for a splat at view-space depth `viewZ` (> 0), given the
// projection's [1][1]. `shrink` blends constant screen size (0) → 1/distance (1).
// The quad size depends only on u_size / projection / viewport — never on the
// sprite's pixel dimensions (it's sampled in normalised gl_PointCoord).
float splatPointSize(float viewZ, float proj11, float shrink) {
  float z = max(viewZ, 0.0001);
  float baseScale = 0.5 * u_viewport_height * proj11;
  return (u_size * baseScale / pow(z, shrink)) / u_pixel_scale;
}

// NOTE: vertex-only helpers (anything using modelViewMatrix / projectionMatrix /
// attributes) do NOT belong here — this file is prepended to the fragment stage
// too, where those built-ins don't exist. Keep them in the *.vert shaders.
