# Uniforms

These are the values supplied to a shader by the tool.

See [Shader Constants](/docs#constants) for tables of available constants.

[View common.frag](/docs#common) for the shared shader source.

## All

| Uniform | Type | Meaning |
| --- | --- | --- |
| `u_time` | `float` | Shader time in seconds. |
| `u_resolution` | `vec2` | Pass resolution in pixels. |
| `u_aspect` | `float` | Pass width / height. |
| `u_pixelScale` | `float` | Pass resolution scale; 1 is full size. |
| `u_mouse` | `vec2` | Pointer position, 0?1 from bottom-left. |
| `u_mouseButton` | `float` | 1 while a pointer button is held. |
| `u_mouseButtons` | `MouseAction` | Per-button state, timing, and positions; includes `MOUSE_ANY`. |
| `u_keyboard` | `KeyboardAction` | Per-key state and timing; includes `KEY_ANY`. |
| `u_drag` | `vec2` | Cumulative pointer drag. |
| `u_scroll` | `vec2` | Cumulative scroll. |
| `u_zoom_towards_mouse` | `vec3` | Zoom offset in xy, sampling scale in z. |



## Mouse, touch, and scrolling

Use mouse button constants, such as `MOUSE_LEFT` or `MOUSE_RIGHT`, to sample `u_mouseButtons`:

 * See [Shader Constants](/docs#constants) for all the available names.

```glsl
float active = u_mouseButtons[MOUSE_LEFT].pressed;
float speed = mix(1.0, 4.0, active);
float pulse = 0.5 + 0.5 * sin(u_time * speed);


// Or any button
bool anyButtonPressed = u_keyboard[MOUSE_ANY].pressed;
```

You can iterate with

```glsl
float heldButtons = 0.0;
for (int i = 0; i < MOUSE_COUNT; i++) {
    heldButtons += u_mouseButtons[i].pressed;
}
```

```glsl
struct MouseAction {
    float pressed;
    float timeSincePressed;
    float timeSinceReleased;
    float pressedThisFrame;
    float releasedThisFrame;
    vec2 pressPosition;
    vec2 releasePosition;
    float cancelled;
};
```

| Value | Type | Meaning |
| --- | --- | --- |
| `pressed` | `float` | 1 if the button is held. 0 if not. |
| `timeSincePressed` | `float` | Seconds since the last press; -1 before any press. |
| `timeSinceReleased` | `float` | Seconds since the last release; -1 before any release. |
| `pressedThisFrame` | `float` | 1 when pressed, for a single frame. |
| `releasedThisFrame` | `float` | 1 when released, for a single frame. |
| `pressPosition` | `vec2` | Position at the latest press. |
| `releasePosition` | `vec2` | Position at the latest normal release. |
| `cancelled` | `float` | 1 when interrupted, for a single frame. |


Timers use real seconds, independent of playback. `MOUSE_ANY` resets its timers on each button event; cancellation does not count as a release.

## Keyboard

Use physical key constants, such as `KEY_SPACE` or `KEY_A`, to sample `u_keyboard`:

 - See [Shader Constants](/docs#constants) for all the available keys.

```glsl
float active = u_keyboard[KEY_SPACE].pressed;
float speed = mix(1.0, 4.0, active);
float pulse = 0.5 + 0.5 * sin(u_time * speed);

// Or any key
bool anyKeyPressed = u_keyboard[KEY_ANY].pressed;
```


You can iterate with

```glsl
float heldKeys = 0.0;
for (int i = 0; i < KEY_COUNT; i++) {
    heldKeys += u_keyboard[i].pressed;
}
```

```glsl
struct KeyboardAction {
    float pressed;
    float timeSincePressed;
    float timeSinceReleased;
    float pressedThisFrame;
    float releasedThisFrame;
};
```
| Value | Type | Meaning |
| --- | --- | --- |
| `pressed` | `float` | 1 if key is held. 0 if not. |
| `timeSincePressed` | `float` | Seconds since the last press; -1 before any press. |
| `timeSinceReleased` | `float` | Seconds since the last release; -1 before any release. |
| `pressedThisFrame` | `float` | 1 when the key was pressed, for a single frame |
| `releasedThisFrame` | `float` | 1 when the key was released, for a single frame |
