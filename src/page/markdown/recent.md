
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


## Debugging: Show values under the cursor

With the Debug tab open, you can test a value on the cursor using:

`
//point [expression]
float foo = uv.x;
// point foo
// point uv.x
`

Pin a point to the screen using
`
// point(0.3, 0.5) uv.x
`
Or using the Debug panel GUI

## Debugging: Showing values in the Graph (Experimental)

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
