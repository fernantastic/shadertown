void main() {
  vOpacityScale = 1.0;
  vColor = vec3(1.0);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vDepth = clamp(length(mvPosition.xyz) / u_far_clip, 0.0, 1.0);

  gl_PointSize = splatPointSize(-mvPosition.z, projectionMatrix[1][1], u_distance_shrink);
  gl_Position = projectionMatrix * mvPosition;
}
