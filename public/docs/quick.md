# Quick Help



## GLSL Reference

- [WebGL fundamentals](https://webglfundamentals.org/webgl/lessons/webgl-shaders-and-glsl.html)
- [WebGL Reference Card](http://www.khronos.org/files/webgl/webgl-reference-card-1_0.pdf), Khronos, handy sheet (Page 3 and 4 recommended)
- See Links for more...


## Available uniforms

These are uniforms set by this page, not part of the GLSL specification.


| Uniform | Type | Meaning |
| --- | --- | --- |
| `u_time` | `float` | Shader time in seconds. |
| `u_resolution` | `vec2` | Pass resolution in pixels. |
| `u_aspect` | `float` | Pass width / height. |
| `u_pixelScale` | `float` | Pass resolution scale; 1 is full size. |
| `u_mouse` | `vec2` | Pointer position, 0?1 from bottom-left. |
| `u_mouseButton` | `float` | 1 while a pointer button is held. |
| `u_mouseButtons` | `MouseButton` | Per-button state, timing, and positions; includes `MOUSE_ANY`. |
| `u_keyboard` | `KeyboardButton` | Per-key state and timing; includes `KEY_ANY`. |
| `u_drag` | `vec2` | Cumulative pointer drag. |
| `u_scroll` | `vec2` | Cumulative scroll. |
| `u_zoom_towards_mouse` | `vec3` | Zoom offset in xy, sampling scale in z. |


More info:
- See [Uniforms](/docs#uniforms)
- See [Shader Constants](/docs#constants)
