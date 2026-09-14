#include "common.frag"

void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);

    vec3 col = vec3(0.);

    col.r = uv.x;
    col.g = uv.y;

    fragColor = vec4(col, 1.0);
}
