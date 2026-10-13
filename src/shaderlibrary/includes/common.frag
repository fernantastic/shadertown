#version 300 es
precision highp float;

uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_mouseButton; // 1.0 while a pointer button is held, else 0.0
uniform vec2 u_drag;
uniform vec2 u_scroll;
uniform vec3 u_zoom_towards_mouse;
uniform float u_aspect;
uniform float u_pixelScale;
uniform samplerCube u_sky1;
uniform float u_timeline_time; // no-edit
uniform float u_timeline_duration; // no-edit

in vec2 vUV;

uniform sampler2D u_pass_1;
uniform sampler2D u_pass_1_data;
uniform sampler2D u_previous_frame;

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

// Shadertoy
//
#ifndef iResolution
// Shadertoy's is a vec3 whose .z is the pixel aspect, which is always 1 here.
#define iResolution vec3(u_resolution, 1.0)
#endif

#ifndef iTime
#define iTime u_time
#endif

#ifndef iTimeDelta
// No per-frame delta uniform exists; shaders that use this are almost always
// just scaling something small by it, and a fixed step is closer than zero.
#define iTimeDelta (1.0 / 60.0)
#endif

#ifndef iFrame
#define iFrame int(u_time * 60.0)
#endif

#ifndef iFrameRate
#define iFrameRate 60.0
#endif

#ifndef iMouse
// u_mouse is 0..1 from the bottom-left; Shadertoy's is in pixels. The zw half
// is the click position, which Shadertoy leaves negative while the button is
// up — a convention shaders test with `iMouse.z > 0.0`.
#define iMouse vec4(u_mouse * u_resolution, \
                    (u_mouseButton > 0.5 ? 1.0 : -1.0) * u_mouse * u_resolution)
#endif

#ifndef iDate
// Year, month (0-based), day, seconds-since-midnight. Static: nothing here
// tracks wall-clock time, and shaders use it as a seed far more often than as
// a clock.
#define iDate vec4(2026.0, 0.0, 1.0, u_time)
#endif

#ifndef iSampleRate
#define iSampleRate 44100.0
#endif
