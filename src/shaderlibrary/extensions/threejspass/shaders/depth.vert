varying float vDepth;
uniform float u_far_clip;

void main() {
  vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
  vDepth = clamp(length(viewPos.xyz) / u_far_clip, 0.0, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
