# Tools to help you visualize and debug


| Instruction | Meaning |
| --- | --- |
| `//point value` | Show a value on the mouse cursor. |
| `//point(x, y) value` | Sample at a fixed position, 0?1 from bottom-left. |
| `//point(position) value` | Use a `vec2` expression for the sample position. |
| `float value = ...; //point` | Inspect the declared variable. |
| `//circle distance` | Draw the sampled distance as a radius. |
| `//circle distance, coordinates` | Use a `vec2` coordinate space for the radius. |
| `//circle-and-point distance` | Show both the circle and value. |
| `//line(a, b, ...)` | Connect normalized positions; up to eight points. |
| `//line(endpoint)` | Draw a segment from the cursor. |
| `//ray(origin, direction)` | Extend a direction toward the canvas edge. |
| `//ray(direction)` | Start the ray at the cursor. |
| `//graph expression` | Plot a scalar expression. |
| `float value = ...; //graph` | Plot the declared float. |
| `//graph` before a float function | Plot the function using its first parameter as x. |

## Point

Move the cursor over the canvas to inspect values.

```glsl
vec2 uv = gl_FragCoord.xy / u_resolution;
float wave = sin(uv.x * TAU);
//point wave
//point uv
```

![Live point probes showing wave and UV values at the cursor.](/docs/images/debugging/point.png)

### Positions and pinning

Parentheses set the position; the expression after them is the value to inspect.

```glsl
//point(0.3, 0.5) wave
//point(u_mouse) wave
```

| Control | Action |
| --- | --- |
| Select | Jump to the annotation. |
| Pin | Click the canvas to write a fixed sample position. |
| Unpin | Remove the fixed position and follow the cursor. |
| Escape | Cancel choosing a pin. |

Expression-based positions follow their expression. Available controls depend on the annotation.

## Circle

The radius is the absolute sampled distance, centered at the probe. Negative distances use dashed circles.

```glsl
vec2 uv = gl_FragCoord.xy / u_resolution;
vec2 p = (uv - 0.5) * vec2(u_aspect, 1.0);
float d = length(p) - 0.2;
//circle d, p
//circle-and-point(0.5, 0.5) d, p
```

![Live distance probes: a solid positive circle and a dashed negative circle.](/docs/images/debugging/circle.png)

Without `, p`, distances use normalized canvas coordinates. Supply the calculation's `vec2` space for aspect correction or scaling. Circles accept the same position forms as points.

## Line and ray

Positions are normalized from bottom-left. A line takes endpoints; a ray takes a direction.

```glsl
vec2 a = vec2(0.2, 0.3);
vec2 b = vec2(0.7, 0.6);
vec2 c = vec2(0.8, 0.2);
//line(a, b, c)
//ray(a, b - a)
```

![Live polyline and ray overlays on the shader canvas.](/docs/images/debugging/line-ray.png)

Convert your coordinates to 0?1 canvas positions first. A zero ray direction has no visible length.

## Graph

Expand **graph** at the bottom of **Debug**. 

```glsl
void main() {
    //graph sin(x * TAU)
    //graph cos(x * TAU)
    fragColor = vec4(1.0);
}
```

![Live graph comparing sine and cosine.](/docs/images/debugging/graph.png)

You can also plot a calculated variable:

```glsl
vec2 uv = gl_FragCoord.xy / u_resolution;
float wave = sin(uv.x * TAU); //graph
//graph wave * 0.5
```

### As a function

Put `//graph` immediately before a function returning `float`. Its first parameter must be a float.

```glsl
//graph
float wave(float x) {
    return sin(x * TAU);
}
```
