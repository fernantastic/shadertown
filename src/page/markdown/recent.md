
## GLSL Reference

- [WebGL fundamentals](https://webglfundamentals.org/webgl/lessons/webgl-shaders-and-glsl.html)
- [WebGL Reference Card](http://www.khronos.org/files/webgl/webgl-reference-card-1_0.pdf), Khronos, handy sheet (Page 3 and 4 recommended)
- See Links for more...

## Available variables

These are uniforms set by this page, not part of the GLSL specification



`float u_time`
Elapsed time in seconds

`vec2 u_resolution`
Canvas resolution in pixels

`float u_aspect`
Canvas width divided by height

`vec2 u_mouse`
Mouse position, normalized to 0–1

`float u_mouseButton`
1 while a pointer button is held, 0 when it's not

`KeyboardButton u_keyboard[KEY_COUNT + 1]`
Read keys with named constants, for example `u_keyboard[KEY_SPACE]` or `u_keyboard[KEY_A]`.
Each entry has `held`, `duration`, `pressedThisFrame`, and `releasedThisFrame` float fields.
`held` is 1 while down. `duration` measures real seconds and retains the completed hold until the next press.
`pressedThisFrame` and `releasedThisFrame` pulse for one rendered frame, including quick taps between frames.
Keyboard input remains active while typing in the editor. Key constants identify physical positions across keyboard layouts.

`MouseButton u_mouseButtons[MOUSE_COUNT + 1]`
Use `MOUSE_LEFT`, `MOUSE_MIDDLE`, `MOUSE_RIGHT`, `MOUSE_BACK`, or `MOUSE_FORWARD`.
Each entry has the same four fields as a keyboard entry, plus `pressPosition`, `releasePosition`, and `cancelled`.
Positions use the same coordinates as `u_mouse`. The primary touch or pen contact drives `MOUSE_LEFT`.
Cancellation pulses for one frame and clears the held state without a release pulse. Losing focus also clears held keys without release actions.
Interactions begin on the canvas and continue outside it. Right-clicking the canvas does not open the browser context menu. Browser shortcuts and other default button actions remain active.
Multiple transitions between frames collapse into one pulse per field; simultaneous press and release pulses are possible.
The Debug tab shows held inputs and the most recent completed input as `(held, duration, pressedThisFrame, releasedThisFrame)`, with a fifth cancellation value for mouse buttons.
The keyboard and mouse sections start collapsed, show a count of held individual inputs, and remember their Expand/Collapse settings in localStorage.

`KEY_ANY` and `MOUSE_ANY`
Use `u_keyboard[KEY_ANY]` or `u_mouseButtons[MOUSE_ANY]` for aggregate input.
`held` means at least one tracked key/button is down. `pressedThisFrame` pulses for every new key/button press, and `releasedThisFrame` for every normal release, even while others remain held.
`duration` measures continuous time with at least one held input and retains that duration after all are up.
Aggregate mouse positions describe the latest press and normal release. `cancelled` pulses when any held button is interrupted.
`KEY_COUNT` and `MOUSE_COUNT` count individual inputs, excluding `ANY`. Iterate with `i < KEY_COUNT` or `i < MOUSE_COUNT`; the aggregate entries are at those counts.

`vec2 u_drag`
Cumulative mouse drag offset:

`vec2 u_scroll`
Cumulative scroll

`vec3 u_zoom_towards_mouse`
Helper for zoom towards the mouse pointer
- xy: additive aspect-correct source-space offset;
- z: UV sampling scale equal to exp(-u_scroll.y)

`PI`
`TAU (2 * PI)`
`SURF_DIST (0.001)`
`EPSILON (0.0001)`


## Debug: Show values under the cursor

With the Debug tab open, you can test a value on the cursor using:

`//point [expression]`
`// point foo`
`// point uv.x`

Pin a point to the screen using
`
// point(0.3, 0.5) uv.x
`
Or use the Debug panel GUI

## Debug: Showing values in the Graph (Experimental)

Open the tweak panel's Debug tab, and open the Graph at the bottom.

These are ways to show values in the debug panel's graph:

Add a graph() function that takes a float for the x axis and returns a float

`float graph(float x) {
    // your content here, e.g.
    return sin(x);
}`

Add //graph followed by an instruction

`// graph sin(x)`

Add //graph pointed at a variable

`
float foo = uv.x;
// graph foo
`

Add //graph after a float

`float foo = sin(PI); // graph`
