uniform sampler2D u_audio_music;

const vec3 paper = vec3(0.91, 0.94, 0.88);
const vec3 muted = vec3(0.35, 0.45, 0.48);
const vec3 cyan = vec3(0.18, 0.88, 0.78);
const vec3 coral = vec3(1.0, 0.34, 0.26);
const vec3 gold = vec3(1.0, 0.73, 0.28);
const uint letters[38] = uint[](
    11245u, 27566u, 14627u, 27502u, 31143u, 31140u, 14699u, 23533u,
    29847u, 4714u, 23469u, 18727u, 24557u, 24573u, 11114u, 27556u,
    11131u, 27565u, 14478u, 29842u, 23407u, 23402u, 23549u, 23213u,
    23186u, 29351u, 31599u, 11415u, 25255u, 25230u, 23497u, 31118u,
    14831u, 29330u, 31727u, 31694u, 0u, 448u
);
const int LABEL_VOLUME = 0;
const int LABEL_SMOOTH = 1;
const int LABEL_PEAK = 2;
const int LABEL_BASS = 3;
const int LABEL_MIDS = 4;
const int LABEL_TREBLE = 5;
const int LABEL_BRIGHTNESS = 6;
const int LABEL_WAVEFORM = 7;
const int LABEL_BPM = 8;
const int LABEL_BEAT = 9;
const int LABEL_LIVE = 10;
const int LABEL_IDLE = 11;
const int LABEL_PHASE = 12;
const int LABEL_LOADING = 13;
const int LABEL_TIME = 14;
const int LABEL_DURATION = 15;
const int LABEL_SECONDS = 16;

const int words[118] = int[](
    21, 14, 11, 20, 12, 4,
    18, 12, 14, 14, 19, 7,
    15, 4, 0, 10,
    1, 0, 18, 18,
    12, 8, 3, 18,
    19, 17, 4, 1, 11, 4,
    1, 17, 8, 6, 7, 19, 13, 4, 18, 18,
    22, 0, 21, 4, 5, 14, 17, 12,
    1, 15, 12,
    1, 4, 0, 19,
    11, 8, 21, 4,
    8, 3, 11, 4,
    15, 7, 0, 18, 4,
    0, 20, 3, 8, 14, 36, 11, 14, 0, 3, 8, 13, 6, 36, 37, 36, 2, 11, 8, 2, 10, 36, 19, 14, 36, 17, 4, 18, 20, 12, 4,
    19, 8, 12, 4,
    3, 20, 17, 0, 19, 8, 14, 13,
    18, 4, 2, 14, 13, 3, 18
);
const int starts[17] = int[](0, 6, 12, 16, 20, 24, 30, 40, 48, 51, 55, 59, 63, 68, 99, 103, 111);
const int lengths[17] = int[](6, 6, 4, 4, 4, 6, 10, 8, 3, 4, 4, 4, 5, 31, 4, 8, 7);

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
    return muted * word(p, origin, 2.0, label)
        + ink * number(p, origin + vec2(124.0, 0.0), 2.0, value * 100.0, 3)
        + muted * 0.14 * track
        + ink * fill;
}

vec3 drawStatus(vec2 p, AudioHelper audio) {
    vec3 col = vec3(0.0);
    float live = audio.isActive;

    col += muted * stroke(p.y - 112.0, 0.4);
    col += mix(gold, cyan, live) * word(p, vec2(1080.0, 48.0), 2.0, live > 0.5 ? LABEL_LIVE : LABEL_IDLE);
    col += mix(gold, cyan, live) * (1.0 - smoothstep(5.0, 6.0, length(p - vec2(1060.0, 53.0))));

    if (live < 0.5) col += gold * word(p, vec2(410.0, 522.0), 2.0, LABEL_LOADING);

    return col;
}

vec3 drawSpectrum(vec2 p, AudioHelper audio) {
    vec3 col = vec3(0.0);
    float live = audio.isActive;

    vec2 offset = p - vec2(600.0, 355.0);
    float radius = length(offset);
    float angle = atan(offset.y, offset.x);
    float around = fract(angle / TAU + 1.0);
    float bin = floor(around * 128.0);
    float frequency = pow((bin + 0.5) / 128.0, 2.6);
    float spectrum = audio_spectrum(u_audio_music, frequency);
    float spoke = pow(max(0.0, cos(around * TAU * 128.0)), 8.0);
    float bar = step(170.0, radius) * (1.0 - smoothstep(172.0 + spectrum * 70.0, 173.0 + spectrum * 70.0, radius)) * spoke;
    vec3 hue = mix(cyan, coral, smoothstep(0.0, 0.45, audio.brightness));
    col += hue * bar * (0.25 + live * 0.75);
    col += hue * stroke(radius - 165.0, 0.65) * 0.35;
    col += muted * stroke(radius - 243.0, 0.45) * 0.3;

    float core = 52.0 + audio.volume * 90.0;
    float warp = sin(angle * 6.0 + u_time * 0.7) * audio.mids * 20.0;
    float glow = exp(-abs(radius - core - warp) / (5.0 + audio.volumeSmooth * 35.0));
    col += hue * glow * (0.18 + audio.volumeSmooth);
    col += hue * stroke(radius - core - warp, 1.5 + audio.bass * 6.0);
    col += coral * stroke(radius - (120.0 + audio.peak * 32.0), 0.7) * audio.peak;
    col += gold * stroke(radius - (70.0 + audio.beatPhase * 90.0), 1.4) * audio.beatPulse;
    float phaseAngle = audio.beatPhase * TAU - PI * 0.5;
    vec2 clockPoint = vec2(cos(phaseAngle), sin(phaseAngle)) * 155.0;
    col += gold * exp(-length(offset - clockPoint) / 4.0) * live;
    float sparkle = pow(max(0.0, cos(angle * 24.0 + audio.beat * 0.3)), 36.0);
    col += gold * sparkle * exp(-abs(radius - 153.0) / 2.0) * audio.treble * 3.0;
    col += paper * word(p, vec2(568.0, 339.0), 2.0, LABEL_BEAT);
    col += paper * number(p, vec2(564.0, 362.0), 3.0, floor(audio.beat), 3);

    return col;
}

vec3 drawMeters(vec2 p, AudioHelper audio) {
    vec3 col = vec3(0.0);

    col += meter(p, vec2(46.0, 188.0), audio.volume, LABEL_VOLUME, cyan);
    col += meter(p, vec2(46.0, 264.0), audio.volumeSmooth, LABEL_SMOOTH, cyan);
    col += meter(p, vec2(46.0, 340.0), audio.peak, LABEL_PEAK, coral);
    col += meter(p, vec2(46.0, 416.0), audio.brightness, LABEL_BRIGHTNESS, gold);
    col += meter(p, vec2(990.0, 188.0), audio.bass, LABEL_BASS, coral);
    col += meter(p, vec2(990.0, 264.0), audio.mids, LABEL_MIDS, cyan);
    col += meter(p, vec2(990.0, 340.0), audio.treble, LABEL_TREBLE, gold);
    col += meter(p, vec2(990.0, 416.0), audio.beatPhase, LABEL_PHASE, gold);

    return col;
}

vec3 drawWaveform(vec2 p, AudioHelper audio) {
    vec3 col = vec3(0.0);

    col += muted * word(p, vec2(46.0, 570.0), 2.0, LABEL_WAVEFORM);
    float x = clamp((p.x - 46.0) / 1108.0, 0.0, 1.0);
    float wave = audio_waveform(u_audio_music, x);
    float waveform = stroke(p.y - (639.0 - wave * 56.0), 1.1);
    float waveformArea = step(46.0, p.x) * step(p.x, 1154.0) * step(590.0, p.y) * step(p.y, 695.0);
    col += cyan * waveform * waveformArea;
    col += muted * stroke(p.y - 639.0, 0.35) * waveformArea * 0.3;

    return col;
}

vec3 drawPlayback(vec2 p, AudioHelper audio) {
    vec3 col = vec3(0.0);

    col += muted * stroke(p.y - 715.0, 0.4);
    col += gold * word(p, vec2(46.0, 744.0), 2.0, LABEL_BPM);
    col += paper * number(p, vec2(82.0, 744.0), 2.0, audio.bpm, 3);
    col += gold * word(p, vec2(700.0, 744.0), 2.0, LABEL_TIME);
    col += paper * number(p, vec2(748.0, 744.0), 2.0, audio.currentTime, 3);
    col += muted * word(p, vec2(782.0, 744.0), 1.5, LABEL_SECONDS);
    col += gold * word(p, vec2(880.0, 744.0), 2.0, LABEL_DURATION);
    col += paper * number(p, vec2(962.0, 744.0), 2.0, audio.duration, 3);
    col += muted * word(p, vec2(998.0, 744.0), 1.5, LABEL_SECONDS);
    float progress = audio.duration > 0.0 ? clamp(audio.currentTime / audio.duration, 0.0, 1.0) : 0.0;
    col += gold * box(p, vec2(46.0 + 554.0 * progress, 700.0), vec2(554.0 * progress, 1.0)) * step(0.0001, progress);

    return col;
}

void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 p = vec2(uv.x, 1.0 - uv.y) * vec2(1200.0, 800.0);
    AudioHelper audio = read_audio_data(u_audio_music);

    vec3 col = vec3(0.018, 0.035, 0.047);
    col += drawStatus(p, audio);
    col += drawSpectrum(p, audio);
    col += drawMeters(p, audio);
    col += drawWaveform(p, audio);
    col += drawPlayback(p, audio);
    col += vec3(0.055, 0.024, 0.008) * audio.beatPulse * audio.isActive;

    fragColor = vec4(pow(max(col, 0.0), vec3(0.88)), 1.0);
}
