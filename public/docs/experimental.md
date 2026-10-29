# Experimental Features

## Two pass

Enable **Second pass** in the advanced section of your sketch settings. Then you can use `main_pass_two()` as a second pass. The first `main()` draws into an intermediate target. The second function composes the image for display, sampling `u_pass_1` as needed.

```glsl
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    fragColor = vec4(uv, 0.5, 1.0);
}

void main_pass_two() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec3 color = texture(u_pass_1, uv).rgb;
    fragColor = vec4(1.0 - color, 1.0); // invert the image
}
```
`fragData` is an additional first-pass output exposed through `u_pass_1_data`. Use it for passing data from `main()` to `main_pass_two()`.

## Previous-frame feedback

Enable **Previous-frame feedback** when your shader needs to sample the earlier rendered image through `u_previous_frame`.

```glsl
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec3 previous = texture(u_previous_frame, uv).rgb;
    float spot = 1.0 - smoothstep(0.01, 0.03, distance(uv, u_mouse));
    fragColor = vec4(max(previous * 0.97, vec3(spot)), 1.0);
}
```
