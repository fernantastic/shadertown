
## GLSL Reference

- [WebGL fundamentals](https://webglfundamentals.org/webgl/lessons/webgl-shaders-and-glsl.html)
- [WebGL Reference Card](http://www.khronos.org/files/webgl/webgl-reference-card-1_0.pdf), Khronos, handy sheet (Page 3 and 4 recommended)
- See Links for more...

## Available variables

These are uniforms set by this page, not part of the GLSL specification

`float u_time` 

elapsed time in seconds  

`vec2 u_resolution` 

canvas resolution in pixels  

`float u_aspect` 

canvas width divided by height  

`vec2 u_mouse` 

mouse position, normalized to 0–1  

`float u_mouseButton` 

1 while a pointer button is held, 0 when it's not  

`vec2 u_drag` 

cumulative mouse drag offset  

`vec2 u_scroll`

cumulative canvas scroll gesture in FragCoord-style zoom units; each CSS pixel contributes -0.0012, with positive input following page scroll direction

`vec3 u_zoom_towards_mouse`

xy: additive aspect-correct source-space offset; z: UV sampling scale equal to `exp(-u_scroll.y)`

`PI`   

`TAU` 

2 * PI  

`SURF_DIST` 

0.001  

`EPSILON` 

0.0001
