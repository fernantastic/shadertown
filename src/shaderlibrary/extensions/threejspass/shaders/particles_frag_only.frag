// These helpers use fragment-stage built-ins (fwidth, discard) and MUST NOT
// be prepended to vertex shaders.  They are exposed via the same import
// (`particlesFragOnly` / `particles_frag_only.frag`) and are concatenated
// into the fragment source after `particles_common.frag`.

float getPointAlpha(sampler2D map, vec2 uv, float alphaClip, float pixelScale) {
    vec4 texel = texture(map, vec2(uv.x, 1.0 - uv.y));
    float luma = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
    float coverage = min(texel.a, luma);
    float threshold = alphaClip;
    float afwidth = fwidth(coverage) * pixelScale;
    if (coverage <= threshold - afwidth * 0.5) discard;
    return texel.a;
}

// Like getPointAlpha, but `alphaOnly` selects which channel drives coverage:
//   alphaOnly <= 0.5 → luma   (opaque / brush sprites whose shape is brightness)
//   alphaOnly  > 0.5 → alpha  (true alpha cut-out sprites)
// Returns the coverage so callers can also use it as the splat's alpha.
float getPointCoverage(sampler2D map, vec2 uv, float alphaClip, float pixelScale, float alphaOnly) {
    vec4 texel = texture(map, vec2(uv.x, 1.0 - uv.y));
    float luma = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
    float coverage = alphaOnly > 0.5 ? texel.a : luma;
    float threshold = alphaClip;
    float afwidth = fwidth(coverage) * pixelScale;
    if (coverage <= threshold - afwidth * 0.5) discard;
    return coverage;
}
