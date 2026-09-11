attribute vec2 aUv;
attribute float aRand;
attribute float aPhase;

void main() {
  vBrightness = splatBrightness(aRand) * u_brightness;
  vLifeAlpha = splatLifeAlpha(aPhase);
  vRotation = aRand * 6.2832;
  vOpacityScale = splatOpacityScale(aRand);
  vColor = passColor(aUv);

  float d = passDistance(aUv);
  vec3 viewPos = splatViewPos(
      aUv, projectionMatrix[0][0], projectionMatrix[1][1], d);
  vDepth = clamp(length(viewPos) / u_far_clip, 0.0, 1.0);

  gl_PointSize =
      splatPointSize(-viewPos.z, projectionMatrix[1][1], u_distance_shrink) * splatSizeScale(aRand);
  gl_Position = projectionMatrix * vec4(viewPos, 1.0);
}
