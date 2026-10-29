# Experimental Features

## Two pass

Enable **Second pass** in the advanced settings for shaders that define `main_pass_two()`. The first `main()` draws into an intermediate target. The second function composes the image for display, sampling `u_pass_1` as needed.

```glsl
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    fragColor = vec4(uv, 0.5, 1.0);
}

void main_pass_two() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec3 color = texture(u_pass_1, uv).rgb;
    fragColor = vec4(1.0 - color, 1.0);
}
```

In this example the second pass inverts the first image. When second-pass rendering is active, `fragData` is an additional first-pass output exposed through `u_pass_1_data`. Use it for supporting data when your rendering setup needs it.

The **Passes** tab exposes the rendering stages available in the current sketch. Options vary with the sketch's setup; adding a function alone does not enable every kind of pass.

The current app configuration hides the Passes tab and detailed pass settings. The second-pass and feedback switches described here are in the editor's advanced settings.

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

This produces a fading trail near the pointer. Feedback is stateful: the current image depends on earlier frames, so jumping time does not necessarily recreate the result of playing through an animation.
