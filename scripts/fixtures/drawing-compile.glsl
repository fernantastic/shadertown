float map(vec2 pos);
float sdCircle(vec2 p, float r) { return length(p) - r; }
float sdBox(vec2 p, vec2 b) { vec2 d = abs(p)-b; return length(max(d,0.0)) + min(max(d.x,d.y),0.0); }
float sdEquilateralTriangle(vec2 p, float r) {
    const float k = sqrt(3.0);
    p.x = abs(p.x) - r;
    p.y = p.y + r/k;
    if(p.x+k*p.y>0.0) p = vec2(p.x-k*p.y,-k*p.x-p.y)/2.0;
    p.x -= clamp(p.x, -2.0*r, 0.0);
    return -length(p)*sign(p.y);
}
float sdRoundedBox(vec2 p, vec2 halfSize, float radius) {
    vec2 q = abs(p) - halfSize + radius;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
float sdSegment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p-a, ba = b-a;
    float h = clamp(dot(pa,ba)/dot(ba,ba), 0.0, 1.0);
    return length(pa - ba*h);
}
float smin(float a, float b, float k, out float blend) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    blend = h;
    return mix(b, a, h) - k * h * (1.0 - h);
}
float opUnion(float a, float b) { return min(a,b); }
float opSubtraction(float a, float b) { return max(-a,b); }
float opIntersection(float a, float b) { return max(a,b); }
float opSmoothUnion(float a, float b, float k) {
    k *= 4.0;
    float h = max(k-abs(a-b),0.0);
    return min(a, b) - h*h*0.25/k;
}
float opSmoothSubtraction(float a, float b, float k) { return -opSmoothUnion(a,-b,k); }
float opSmoothIntersection(float a, float b, float k) { return -opSmoothUnion(-a,-b,k); }
float opRound(float d, float r) { return d - r; }
float opOnion(float d, float r) { return abs(d) - r; }
float sdChamferBox(vec2 p, vec2 b, float chamfer) {
    p = abs(p)-b;
    p = (p.y>p.x) ? p.yx : p.xy;
    p.y += chamfer;
    const float k = 1.0-sqrt(2.0);
    if(p.y<0.0 && p.y+p.x*k<0.0) return p.x;
    if(p.x<p.y) return (p.x+p.y)*sqrt(0.5);
    return length(p);
}
vec3 debug_sdf(float d) {
    vec3 col = vec3(1.0) - sign(d)*vec3(0.1,0.4,0.7);
    col *= 1.0 - exp(-3.0*abs(d));
    col *= 0.8 + 0.2*cos(120.0*d);
    col = mix(col, vec3(1.0), 1.0-smoothstep(0.0,0.015,abs(d)));
    return col;
}
#define SMOOTHNESS 0.006
float smoothEdge(float distance) { return smoothstep(-SMOOTHNESS, SMOOTHNESS, -distance); }
vec4 render(vec2 p) {
    float d = 1e20;
    p *= 1.568;
    float d1 = sdChamferBox(p, vec2(0.219, 0.378), 0.082);
    float d2 = sdBox(p + vec2(0.291, 0.309), vec2(0.166, 0.31));
    d = opUnion(d1, d2);
    float od = d;
    float blendAmount = 0.195;
    float blend;
    d = smin(d1, d2, blendAmount, blend);
    //point-circle d
    //point d2
    //point d
    float tt = 0.0;
    vec2 ro = vec2(0.5) - 0.043;
    vec2 rd = normalize(vec2(0.3, -0.5));
    //point(ro)
    //ray(ro, rd)
    for(int i = 0; i < 8; i++) {
        tt += 1. / 10.;
        vec2 pp = ro + rd * tt;
        //line(ro, pp)
        //circle(pp) .2
        //point(pp)
    }
    vec3 col = vec3(0.241, 0.286, 0.533);
    vec3 col_shape1 = vec3(0.291, 0.84, 0.769);
    vec3 col_shape2 = vec3(0.946, 0.285, 0.698);
    col = mix(col_shape1, col_shape2, blend);
    float alpha = smoothEdge(d);
    return vec4(col, alpha);
}
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 uv_aspect_corrected = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
    vec2 st = uv_aspect_corrected;
    vec3 col = vec3(0.176, 0.117, 0.199);
    vec4 sdfColor = render(st);
    col.rgb = mix(col, sdfColor.rgb, sdfColor.a);
    fragColor = vec4(col, 1.0);
}
