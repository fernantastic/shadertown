#version 300 es
precision highp float;

uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_mouseButton; // 1.0 while a pointer button is held, else 0.0
uniform vec2 u_drag;
uniform float u_aspect;
uniform float u_pixelScale;
uniform samplerCube u_sky1;
uniform float u_timeline_time; // no-edit
uniform float u_timeline_duration; // no-edit

in vec2 vUV;

uniform sampler2D u_pass_1;
uniform sampler2D u_pass_1_data;

#ifdef USE_SECOND_PASS
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragData;
#else
out vec4 fragColor;
#endif

#define PI         3.141592653589793
#define TAU        6.28318530718

#define SURF_DIST  0.001
#define EPSILON    0.0001


float saturate(float v) {
    return clamp(v, 0.0, 1.0);
}

float smoothstep_r(vec2 range, float v)
{
    return smoothstep(range.x, range.y, v);
}
// Smootherstep (smoother than smoothstep)
float smootherstep(float edge0, float edge1, float x) {
    float t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}
float smootherstep_r(vec2 range, float v)
{
    return smootherstep(range.x, range.y, v);
}

// Smootheststep (even smoother)
float smootheststep(float edge0, float edge1, float x) {
    float t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    return t * t * t * t * (t * (t * (t * -20.0 + 70.0) - 84.0) + 35.0);
}
float smootheststep_r(vec2 range, float v)
{
    return smootheststep(range.x, range.y, v);
}

vec3 palette(float t, vec3 a, vec3 b, vec3 c, vec3 d)
{
    return a + b * cos(TAU * (c * t + d));
}

// Gradient between multiple colors
vec3 gradientMulti(vec3 colors[4], float t) {
    t = clamp(t, 0.0, 1.0) * 3.0;
    int index = int(floor(t));
    float localT = fract(t);
    return mix(colors[index], colors[min(index + 1, 3)], localT);
}

float gradientMultiHue(float v[4], float t) {
    t = clamp(t, 0.0, 1.0) * 3.0;
    int index = int(floor(t));
    float localT = fract(t);
    return mix(v[index], v[min(index + 1, 3)], localT);
}

float unpackRGBAToDepth(vec4 value) {
    const vec4 bitShift = vec4(
            1.0 / (256.0 * 256.0 * 256.0),
            1.0 / (256.0 * 256.0),
            1.0 / 256.0,
            1.0
        );
    return dot(value, bitShift);
}

vec3 blend_normal(vec3 base, vec3 over, float alpha) {
    return mix(base, over, clamp(alpha, 0.0, 1.0));
}

vec3 blend_add(vec3 base, vec3 over, float alpha) {
    return base + over * clamp(alpha, 0.0, 1.0);
}

vec3 blend_screen(vec3 base, vec3 over, float alpha) {
    vec3 o = over * clamp(alpha, 0.0, 1.0);
    return 1.0 - (1.0 - base) * (1.0 - o);
}

vec3 blend_softlight(vec3 base, vec3 over, float alpha) {
    // Lightweight soft-light approximation for artistic mixing.
    vec3 o = mix(vec3(0.5), over, clamp(alpha, 0.0, 1.0));
    return mix(
        sqrt(max(base, 0.0)) * (2.0 * o - 1.0) + 2.0 * base * (1.0 - o),
        base - (1.0 - 2.0 * o) * base * (1.0 - base),
        step(0.5, o)
    );
}

vec3 blend(float mode, vec3 col_1, vec3 col_2, float strength) {
    float m = floor(mode + 0.5);

    if (m < 0.5) {
        // 0 = normal over
        return blend_normal(col_1, col_2, strength);
    } else if (m < 1.5) {
        // 1 = additive
        return blend_add(col_1, col_2, strength);
    } else if (m < 2.5) {
        // 2 = screen
        return blend_screen(col_1, col_2, strength);
    } else {
        // 3 = soft light
        return blend_softlight(col_1, col_2, strength);
    }
}


void mix_passes(vec3 col_1, float depth_1, vec4 col_2, float depth_2, out vec3 col, out float depth, float blendMode)
{
    // Small epsilon keeps 8-bit depth quantisation and filtering from
    // producing flickery edge swaps where the two depths are effectively equal.
    bool pass2_in_front = depth_2 > 0.005 && depth_2 + 0.002 < depth_1;

    if (blendMode < -0.5) {
        // No blending — original depth-test behavior
        col = pass2_in_front ? col_2.rgb : col_1;
    } else if (pass2_in_front) {
        // Blend geo over raymarch only when geo is actually in front.
        // geoCol is rendered with NormalBlending over (0,0,0,0), so its RGB
        // is pre-multiplied by its alpha. Un-premultiply for correct blending.
        float a = clamp(col_2.a, 0.0, 1.0);
        vec3 unPre = a > 0.001 ? col_2.rgb / a : vec3(0.0);
        col = blend(blendMode, col_1, unPre, a);
    } else {
        // Geo is behind — keep raymarch color unmodified.
        col = col_1;
    }

    depth = pass2_in_front ? depth_2 : depth_1;
}


// simple hash noise from screen position
float hash21(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
}

vec3 rotateY(vec3 n, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec3(
        c * n.x + s * n.z,
        n.y,
        -s * n.x + c * n.z
    );
}

vec2 to_polar(vec2 p)
{
    return vec2(length(p), atan(p.y, p.x));
}

void randomize_uv(vec2 uv, float randomizeRay, out vec2 result)
{
    vec2 noise = vec2(
            hash21(gl_FragCoord.xy * 0.866 + randomizeRay),
            hash21(gl_FragCoord.yx * 0.866 + randomizeRay + 1.0)
        ) - 0.5;
    result = uv + noise * randomizeRay * 0.01;
}

float dither(sampler2D tex, vec2 uv, vec2 texelSize)
{
    return texture(tex, uv * texelSize).r;
}
