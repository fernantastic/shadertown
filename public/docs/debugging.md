# Debugging and graphs

Open the tweak panel's **Debug** tab to inspect built-in values, draw diagnostic overlays on the shader canvas, and graph calculations. Drawing and graph instructions are special GLSL comments; they leave the normal shader output unchanged.

## Drawing instructions at a glance

Write an instruction after its variables are in scope. Spaces after `//` are optional: `//point` and `// point` both work.

| Instruction | Purpose |
| --- | --- |
| `//point expression` | Read a scalar or vector at the cursor and show its value |
| `//point(x, y) expression` | Read at a fixed normalized canvas position |
| `//point(position) expression` | Place the probe using a `vec2` expression |
| `//circle distance` | Draw a circle using the magnitude of a scalar distance |
| `//circle distance, coordinates` | Interpret that distance in a specified coordinate space |
| `//circle-and-point distance` | Draw the distance circle together with the point/value details |
| `//line(origin, endpoint)` | Draw a line segment between normalized positions |
| `//line(origin, point2, point3)` | Draw a connected polyline |
| `//ray(origin, direction)` | Draw a ray from a normalized position in a direction |

## Inspect values with //point

Place a point instruction inside `main()` after the calculation you want to inspect:

```glsl
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float wave = sin(uv.x * TAU);
    //point wave
    //point uv
    fragColor = vec4(vec3(wave * 0.5 + 0.5), 1.0);
}
```

With **Debug** open, move the cursor over the canvas. Each expression is evaluated at the sampled fragment. Scalars and vectors can be inspected, including float, integer, unsigned integer, and boolean values.

A bare point instruction after a scalar or vector declaration uses the declared variable:

```glsl
float wave = sin(uv.x * TAU); //point
vec3 color = vec3(uv, 0.5); //point
```

A local variable must exist at the instruction's source location. For example, place `//point wave` after the declaration of `wave`, not before it.

### Fixed positions and expression positions

Positions are normalized to the canvas: `(0, 0)` is bottom-left, `(1, 1)` is top-right.

```glsl
//point(0.3, 0.5) wave
//point(vec2(0.75, 0.5)) wave
//point(u_mouse) wave
```

The first form uses two numeric coordinates between 0 and 1. The other forms use a `vec2` expression. Two scalar expressions are also accepted:

```glsl
float probeX = 0.5 + 0.2 * sin(u_time);
//point(probeX, 0.5) wave
```

The parentheses immediately after `point` specify where to place the probe. The expression after those parentheses specifies what to inspect. Without a position, the probe follows the cursor.

### Select, Pin, and Unpin

The **Point tests** list in **Debug** shows the annotations and their sampled values.

- **Select** jumps to the annotation in the editor.
- **Pin** lets you click the canvas to choose a fixed sample position; the tool writes that position into the annotation.
- **Unpin** removes an editable fixed position so the probe can follow the cursor again.
- **Escape** cancels choosing a pin position.

Controls are available where the annotation and its source support them. Expression-based positions move according to the expression rather than a manually selected pin.

## Visualize distances with //circle

A circle instruction expects a numeric scalar. Its absolute value sets the displayed radius. Negative distances use the negative-distance appearance.

```glsl
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float distanceToEdge = length(uv - 0.5) - 0.2;
    //circle distanceToEdge
    fragColor = vec4(vec3(step(0.0, -distanceToEdge)), 1.0);
}
```

The diagnostic circle is centered at the sample position, which follows the cursor unless pinned. It shows the sampled distance, rather than automatically drawing the entire boundary of your shape.

### Use the calculation's coordinate space

By default the radius is interpreted in normalized canvas coordinates. Supply a second expression when the distance was calculated in another space:

```glsl
vec2 p = (uv - 0.5) * vec2(u_aspect, 1.0);
float distanceToEdge = length(p) - 0.2;
//circle distanceToEdge, p
```

The second expression must be a `vec2`. The tool uses its screen-space derivatives to convert the scalar distance into an overlay radius. This is useful for aspect-correct coordinates, scaling, and zooming.

A circle can also be pinned, and it can infer the variable from a declaration:

```glsl
//circle(0.5, 0.5) distanceToEdge, p
float radius = 0.15; //circle
```

### Show the value and circle together

Use `//circle-and-point` for a distance circle with the point and value details:

```glsl
//circle-and-point distanceToEdge, p
//circle-and-point(0.5, 0.5) distanceToEdge, p
```

It accepts the same position and coordinate-space forms as `//circle`.

## Draw segments and polylines with //line

Put the positions inside the parentheses. Each position must evaluate to a `vec2` in normalized canvas coordinates.

```glsl
vec2 a = vec2(0.2, 0.3);
vec2 b = vec2(0.7, 0.6);
vec2 c = vec2(0.8, 0.2);
//line(a, b)
//line(a, b, c)
```

The first instruction draws one segment. The second connects `a` to `b` to `c`. A line supports at most eight points.

For a segment starting at the cursor, provide only its endpoint:

```glsl
//line(vec2(0.8, 0.5))
```

Convert positions from your own coordinate system to normalized canvas coordinates before using them here. Unlike a circle's optional coordinate-space expression, line vertices specify the actual displayed positions.

## Draw directions with //ray

A ray takes an origin and a direction. The second argument is a direction vector, not an endpoint.

```glsl
vec2 origin = vec2(0.5, 0.5);
vec2 direction = vec2(cos(u_time), sin(u_time));
//ray(origin, direction)
```

The displayed ray extends toward the canvas edge. A zero direction produces no visible ray length. Supply only a direction to start the ray at the cursor:

```glsl
//ray(vec2(1.0, 0.3))
```

Use `//line(origin, endpoint)` when you want a finite segment ending at a particular position.

## Graph calculations with //graph

Open **Debug**, then expand **graph** at the bottom of the panel. Use the **0 to 1** or **-1 to 1** preset to choose a useful view. Drag within the graph to pan, and drag its resize handle for more room.

### Graph an expression

Place `//graph` on its own line followed by a scalar expression:

```glsl
void main() {
    //graph sin(x * TAU)
    fragColor = vec4(1.0);
}
```

In graph expressions, the tool supplies `x` for the horizontal axis when your source has not declared it. The commented expression is evaluated by the graph, so it does not need to be executable shader output.

### Graph a calculated variable

Put the instruction after a variable is defined, or directly after an initialized float declaration:

```glsl
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float wave = sin(uv.x * TAU);
    //graph wave
    float ramp = uv.x * uv.x; //graph
    fragColor = vec4(vec3(wave * 0.5 + 0.5), 1.0);
}
```

The trailing form requires an initialized `float` declaration. A standalone `//graph wave` must be placed where `wave` is in scope.

The graph evaluates the shader along a horizontal slice: `gl_FragCoord.x` follows the graph's x coordinate multiplied by `u_resolution.x`, while `gl_FragCoord.y` is halfway up the rendering resolution. This lets ordinary UV calculations vary along the graph's x axis.

### Graph a function

Place a bare `//graph` on the line immediately before a function returning `float`:

```glsl
//graph
float wave(float x) {
    return sin(x * TAU);
}

void main() {
    fragColor = vec4(1.0);
}
```

The first parameter must be a `float`; the graph supplies its x coordinate. Supported additional input parameters receive zero values. To choose other parameter values, use a wrapper function with one float parameter that calls your function with explicit arguments.

The function name is your choice. Naming a function `graph` alone does not enable plotting; add the `//graph` annotation.

### Compare multiple graphs

Add more than one instruction to overlay their plots:

```glsl
void main() {
    //graph sin(x * TAU)
    //graph cos(x * TAU)
    //graph x * x
    fragColor = vec4(1.0);
}
```

The graph assigns colors to the instructions in source order. Time, uniforms, and supported render inputs can affect the plotted result, so a plot may animate with your shader.

Graphing is experimental. If a calculation cannot be evaluated, start with a self-contained float function and add its dependencies gradually.

## Inspect built-in values

The **Debug** tab also lists pass resolutions and the current built-in uniforms. Expand `u_keyboard` or `u_mouseButtons` to see their values and struct-field names. The count beside each foldout reports held individual inputs, excluding `ANY`.

Use this to check whether input is reaching the shader before changing your interaction math. See [Shader Constants](/docs#key-and-mouse-constants) for the full input fields and constants.

## Work through a compile error

1. Read the first error message and locate its source line in the editor.
2. Check punctuation, matching braces, variable names, and types.
3. Reduce the failing expression to something simple and compile again.
4. Restore the calculation a piece at a time.

GLSL distinguishes floats, integers, and vector types. Use compatible operands and explicit conversions where needed. A shader that compiles can still produce unexpected output; write an intermediate value into `fragColor` to inspect it visually.

## A slow or blank image

Check compile errors first, then inspect alpha and color values. Reduce resolution if necessary. Check texture sources and UVs, and remember that feedback depends on earlier frames. See [Rendering and Passes](/docs#rendering).
