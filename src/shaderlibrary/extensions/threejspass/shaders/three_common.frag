vec4 packDepthToRGBA(const in float depth) {
  const vec4 bitShift = vec4(
    256.0 * 256.0 * 256.0,
    256.0 * 256.0,
    256.0,
    1.0
  );
  const vec4 bitMask = vec4(
    0.0,
    1.0 / 256.0,
    1.0 / 256.0,
    1.0 / 256.0
  );
  vec4 res = fract(depth * bitShift);
  res -= res.xxyz * bitMask;
  return res;
}
