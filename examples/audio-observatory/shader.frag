uniform sampler2D u_audio_music;

const vec3 paper = vec3(0.91, 0.94, 0.88);
const vec3 muted = vec3(0.35, 0.45, 0.48);
const vec3 cyan = vec3(0.18, 0.88, 0.78);
const vec3 coral = vec3(1.0, 0.34, 0.26);
const vec3 gold = vec3(1.0, 0.73, 0.28);
const uint letters[38] = uint[](11245u, 27566u, 14627u, 27502u, 31143u, 31140u, 14699u, 23533u, 29847u, 4714u, 23469u, 18727u, 24557u, 24573u, 11114u, 27556u, 11131u, 27565u, 14478u, 29842u, 23407u, 23402u, 23549u, 23213u, 23186u, 29351u, 31599u, 11415u, 25255u, 25230u, 23497u, 31118u, 14831u, 29330u, 31727u, 31694u, 0u, 448u);
const int words[198] = int[](0, 20, 3, 8, 14, 36, 14, 1, 18, 4, 17, 21, 0, 19, 14, 17, 24, 18, 14, 20, 13, 3, 36, 8, 13, 19, 14, 36, 11, 8, 6, 7, 19, 21, 14, 11, 20, 12, 4, 18, 12, 14, 14, 19, 7, 15, 4, 0, 10, 1, 0, 18, 18, 12, 8, 3, 18, 19, 17, 4, 1, 11, 4, 1, 17, 8, 6, 7, 19, 13, 4, 18, 18, 22, 0, 21, 4, 5, 14, 17, 12, 1, 15, 12, 1, 4, 0, 19, 11, 8, 21, 4, 8, 3, 11, 4, 15, 7, 0, 18, 4, 12, 14, 13, 15, 11, 0, 8, 18, 8, 17, 36, 37, 36, 3, 0, 13, 2, 4, 36, 14, 5, 36, 19, 7, 4, 36, 4, 11, 4, 2, 19, 17, 14, 13, 8, 2, 36, 5, 0, 8, 17, 8, 4, 18, 36, 37, 36, 2, 2, 26, 0, 20, 3, 8, 14, 36, 11, 14, 0, 3, 8, 13, 6, 36, 37, 36, 2, 11, 8, 2, 10, 36, 19, 14, 36, 17, 4, 18, 20, 12, 4, 12, 0, 13, 20, 0, 11, 36, 1, 4, 0, 19, 36, 6, 17, 8, 3);
const int starts[18] = int[](0, 17, 33, 39, 45, 49, 53, 57, 63, 73, 81, 84, 88, 92, 96, 101, 151, 182);
const int lengths[18] = int[](17, 16, 6, 6, 4, 4, 4, 6, 10, 8, 3, 4, 4, 4, 5, 50, 31, 16);

float glyph(vec2 p, int code) {
    ivec2 cell = ivec2(floor(p));
    if (cell.x < 0 || cell.x >= 3 || cell.y < 0 || cell.y >= 5) return 0.0;
    return float((letters[code] >> uint(14 - cell.y * 3 - cell.x)) & 1u);
}

float word(vec2 p, vec2 origin, float scale, int id) {
    vec2 q = (p - origin) / scale;
    int letter = int(floor(q.x / 4.0));
    if (letter < 0 || letter >= lengths[id] || q.y < 0.0 || q.y >= 5.0) return 0.0;
    return glyph(vec2(mod(q.x, 4.0), q.y), words[starts[id] + letter]);
}

float number(vec2 p, vec2 origin, float scale, float value, int digits) {
    vec2 q = (p - origin) / scale;
    int column = int(floor(q.x / 4.0));
    if (column < 0 || column >= digits || q.y < 0.0 || q.y >= 5.0) return 0.0;
    float divisor = pow(10.0, float(digits - column - 1));
    int digit = int(mod(floor(max(value, 0.0) / divisor), 10.0));
    return glyph(vec2(mod(q.x, 4.0), q.y), 26 + digit);
}

float box(vec2 p, vec2 center, vec2 halfSize) {
    vec2 q = abs(p - center) - halfSize;
    return 1.0 - smoothstep(0.0, 1.0, max(q.x, q.y));
}

float stroke(float distance, float width) {
    return 1.0 - smoothstep(width, width + 1.1, abs(distance));
}

vec3 meter(vec2 p, vec2 origin, float value, int label, vec3 ink) {
    float track = box(p, origin + vec2(82.0, 30.0), vec2(82.0, 4.0));
    float fill = track * (1.0 - step(origin.x + 164.0 * clamp(value, 0.0, 1.0), p.x));
    return muted * word(p, origin, 2.0, label) + ink * number(p, origin + vec2(124.0, 0.0), 2.0, value * 100.0, 3) + muted * 0.14 * track + ink * fill;
}

void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 p = vec2(uv.x, 1.0 - uv.y) * vec2(1200.0, 800.0);
    AudioHelper audio = read_audio_data(u_audio_music);
    float live = audio.isActive;
    vec3 col = vec3(0.018, 0.035, 0.047);
    float grid = max(stroke(mod(p.x, 40.0) - 20.0, 0.25), stroke(mod(p.y, 40.0) - 20.0, 0.25));
    col += grid * vec3(0.008, 0.018, 0.021);
    col += paper * word(p, vec2(44.0, 38.0), 4.0, 0);
    col += muted * word(p, vec2(46.0, 76.0), 2.0, 1);
    col += muted * stroke(p.y - 112.0, 0.4);
    col += mix(gold, cyan, live) * word(p, vec2(1080.0, 48.0), 2.0, live > 0.5 ? 12 : 13);
    col += mix(gold, cyan, live) * (1.0 - smoothstep(5.0, 6.0, length(p - vec2(1060.0, 53.0))));

    vec2 q = p - vec2(600.0, 355.0);
    float r = length(q);
    float angle = atan(q.y, q.x);
    float around = fract(angle / TAU + 1.0);
    float bin = floor(around * 128.0);
    float frequency = pow((bin + 0.5) / 128.0, 2.6);
    float spectrum = audio_spectrum(u_audio_music, frequency);
    float spoke = pow(max(0.0, cos(around * TAU * 128.0)), 8.0);
    float bar = step(170.0, r) * (1.0 - smoothstep(172.0 + spectrum * 70.0, 173.0 + spectrum * 70.0, r)) * spoke;
    vec3 hue = mix(cyan, coral, smoothstep(0.0, 0.45, audio.brightness));
    col += hue * bar * (0.25 + live * 0.75);
    col += hue * stroke(r - 165.0, 0.65) * 0.35;
    col += muted * stroke(r - 243.0, 0.45) * 0.3;

    float core = 52.0 + audio.volume * 90.0;
    float warp = sin(angle * 6.0 + u_time * 0.7) * audio.mids * 20.0;
    float glow = exp(-abs(r - core - warp) / (5.0 + audio.volumeSmooth * 35.0));
    col += hue * glow * (0.18 + audio.volumeSmooth);
    col += hue * stroke(r - core - warp, 1.5 + audio.bass * 6.0);
    col += coral * stroke(r - (120.0 + audio.peak * 32.0), 0.7) * audio.peak;
    col += gold * stroke(r - (70.0 + audio.beatPhase * 90.0), 1.4) * audio.beatPulse;
    float phaseAngle = audio.beatPhase * TAU - PI * 0.5;
    vec2 clockPoint = vec2(cos(phaseAngle), sin(phaseAngle)) * 155.0;
    col += gold * exp(-length(q - clockPoint) / 4.0) * live;
    float sparkle = pow(max(0.0, cos(angle * 24.0 + audio.beat * 0.3)), 36.0);
    col += gold * sparkle * exp(-abs(r - 153.0) / 2.0) * audio.treble * 3.0;
    col += paper * word(p, vec2(568.0, 339.0), 2.0, 11);
    col += paper * number(p, vec2(564.0, 362.0), 3.0, floor(audio.beat), 3);

    col += meter(p, vec2(46.0, 188.0), audio.volume, 2, cyan);
    col += meter(p, vec2(46.0, 264.0), audio.volumeSmooth, 3, cyan);
    col += meter(p, vec2(46.0, 340.0), audio.peak, 4, coral);
    col += meter(p, vec2(46.0, 416.0), audio.brightness, 8, gold);
    col += meter(p, vec2(990.0, 188.0), audio.bass, 5, coral);
    col += meter(p, vec2(990.0, 264.0), audio.mids, 6, cyan);
    col += meter(p, vec2(990.0, 340.0), audio.treble, 7, gold);
    col += meter(p, vec2(990.0, 416.0), audio.beatPhase, 14, gold);

    col += muted * word(p, vec2(46.0, 570.0), 2.0, 9);
    float x = clamp((p.x - 46.0) / 1108.0, 0.0, 1.0);
    float wave = audio_waveform(u_audio_music, x);
    float waveform = stroke(p.y - (639.0 - wave * 56.0), 1.1);
    float waveformArea = step(46.0, p.x) * step(p.x, 1154.0) * step(590.0, p.y) * step(p.y, 695.0);
    col += cyan * waveform * waveformArea;
    col += muted * stroke(p.y - 639.0, 0.35) * waveformArea * 0.3;
    col += muted * stroke(p.y - 715.0, 0.4);
    col += gold * word(p, vec2(46.0, 744.0), 2.0, 10);
    col += paper * number(p, vec2(82.0, 744.0), 2.0, audio.bpm, 3);
    col += muted * word(p, vec2(142.0, 744.0), 1.5, 17);
    col += muted * word(p, vec2(46.0, 778.0), 1.5, 15);
    if (live < 0.5) col += gold * word(p, vec2(410.0, 522.0), 2.0, 16);
    col += vec3(0.055, 0.024, 0.008) * audio.beatPulse * live;
    fragColor = vec4(pow(max(col, 0.0), vec3(0.88)), 1.0);
}
