# Audio

## Adding an audio track

Add a `sampler2D` with a name starting with `u_audio_`:

```glsl
uniform sampler2D u_audio_music;
```

Choose a source from the burger menu in the Values panel.

## Reading audio in your shader

Use `u_audio_all` to read all audio output combined. This is better if the shader will be in a demo.

```glsl
AudioHelper audio = read_audio_data(u_audio_all);
float strength = audio.volume;
```

Or read a specific audio uniform's data.

```glsl
AudioHelper music = read_audio_data(u_audio_music);
```

## Available audio data

```glsl
struct AudioHelper {
    float volume;
    float volumeSmooth;
    float peak;
    float bass;
    float mids;
    float treble;
    float brightness;
    float isActive;
    float bpm;
    float beat;
    float beatPhase;
    float beatPulse;
    float duration;
    float currentTime;
};
```

| Value | Range | Meaning |
| --- | --- | --- |
| `volume` | 0 to 1 | Current RMS amplitude. |
| `volumeSmooth` | 0 to 1 | Smoothed RMS amplitude. |
| `peak` | 0 to 1 | Maximum absolute waveform amplitude. |
| `bass` | 0 to 1 | Strength from 20 to 250 Hz. |
| `mids` | 0 to 1 | Strength from 250 to 4,000 Hz. |
| `treble` | 0 to 1 | Strength from 4,000 to 20,000 Hz, limited by the sample rate. |
| `brightness` | 0 to 1 | Spectral center of gravity, normalized to half the sample rate. |
| `isActive` | 0 or 1 | 1 when the source is ready and running; otherwise 0. |
| `bpm` | 1 to 1,000 | Configured beats per minute. |
| `beat` | 0 and above | Continuous beat position, starting at 0. |
| `beatPhase` | 0 up to 1 (exclusive) | Position within the current beat. |
| `beatPulse` | 0 to 1 | 1 at each beat, followed by a short decay. |
| `duration` | 0 and above | File duration in seconds; 0 for microphone input or while unknown. |
| `currentTime` | 0 to `duration` | File position in seconds, following seeking and looping; 0 for microphone input or while duration is unknown. |

### Waveform

Sample a position, 0 to 1, within the current waveform. Returns -1 to 1.

```glsl
float wave = audio_waveform(u_audio_music, uv.x);
```

### Spectrum

Sample a position, 0 to 1, from low to high frequencies. Returns 0 to 1.

```glsl
float strength = audio_spectrum(u_audio_music, uv.x);
```

## Settings and BPM

Open the gear beside the audio selector for more settings.

| Setting | Meaning |
| --- | --- |
| BPM | Manual tempo; default=120. |
| First beat delay | Samples before the first beat; |
| Loop | Repeat the audio; enabled by default. Unavailable for microphone input. |
