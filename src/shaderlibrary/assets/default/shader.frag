#include "common.frag"
uniform float u_speed; // 1.0
uniform float u_exposure; // 2.0 [0, 4]


vec3 view_dir(float fov, float aspect, float pitch, vec2 uv)
{
    vec3 rd;

    float height = tan(fov * 0.5) * 2.0;
    float width = height * aspect;
    vec2 pos = (uv - 0.5) * vec2(width, height);

    vec3 right = vec3(1.0,0.0,0.0);
    vec3 fwd = vec3(0.0, sin(pitch), cos(pitch));
    vec3 up = cross(fwd, right);

    rd = normalize(right * pos.x + up * pos.y + fwd);

    return rd;
}


void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);

    vec3 ro = vec3(-0.16, 0.796, 0.212) + u_time * vec3(0.0, 0.0, 0.924) * 0.742 * u_speed;
    vec3 rd = view_dir(45., u_aspect, -0.244, uv);

    float groundDist = -ro.y / rd.y;
    vec3 gp = ro + rd * groundDist;

    vec3 col = vec3(0.687);

    float b_sky = saturate(sign(rd.y));
    float b_gr = 1.0-saturate(-sign(-rd.y));

    col = mix(
        vec3(0.102, 0.515, 1.0),
        vec3(0.281, 0.843, 0.5),
        b_gr
    );
    
    // float d = 0.0;
    // const int STEPS = 30;
    // float t = 0.;
    // for(int i = 0; i < STEPS; i++)
    // {
    //     t = float(i) / float(STEPS);
    // }
    
    fragColor = vec4(col, 1.0);
}
