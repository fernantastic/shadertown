precision highp float;

uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_mouse;

out vec4 fragColor;

vec3 hsv2rgb(vec3 hsv) {
    float hue = fract(hsv.x) * 6.0;
    int sector = int(hue);
    float fraction = fract(hue);
    float high = hsv.z;
    float low = high * (1.0 - hsv.y);
    float rising = mix(low, high, fraction);
    float falling = mix(high, low, fraction);

    if (sector == 0) return vec3(high, rising, low);
    if (sector == 1) return vec3(falling, high, low);
    if (sector == 2) return vec3(low, high, rising);
    if (sector == 3) return vec3(low, falling, high);
    if (sector == 4) return vec3(rising, low, high);
    return vec3(high, low, falling);
}

void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float wave = sin(uv.y * 18.0 + u_time * 1.5) * 0.04;
    vec3 col = vec3(0.95, 0.25, 0.55);

    float h = 25.0;
    vec2 m = vec2(
        mod(gl_FragCoord.x, h) / h,
        mod(gl_FragCoord.y, h) / h
    );
    m = mod( m + vec2(-1., 1.) * u_time * 0.4, 1.0);
    float d = 1.0 - length(m - vec2(0.5)) / 0.5;

    vec2 mouseDelta = uv - u_mouse;
    mouseDelta.x *= u_resolution.x / u_resolution.y;
    float ms = clamp(length(mouseDelta) / 5.0, 0.0, 1.0);
    ms = smoothstep(0.0, 0.15, ms) / 0.1;
    float fl = 0.1 + ms * 0.03;
    d = smoothstep(fl, max(fl+0.01, clamp(0.5 + sin(u_time * 1.0) * 0.3, 0., 1.)), d);
    d = clamp(d - ms * 0.03, 0., 1.);

    float hue = uv.y;
    col = hsv2rgb(vec3(hue, 1.0, 1.0));
    col *= d;

    fragColor = vec4(col, 1.0);
}
