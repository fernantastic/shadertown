// Three.js geo-pass shader contract.
// The host shader pipeline binds these textures when a ThreeJSPass is active.
uniform sampler2D u_pass_geo_color;
uniform sampler2D u_pass_geo_depth;
uniform sampler2D u_pass_geo_normals;
uniform samplerCube u_pass_geo_cube;
uniform samplerCube u_pass_geo_cube_depth;

vec3 threejs_geo_normal(vec2 uv) {
  return texture(u_pass_geo_normals, uv).rgb * 2.0 - 1.0;
}

float threejs_unpack_depth(vec4 value) {
  const vec4 bitShift = vec4(
    1.0 / (256.0 * 256.0 * 256.0),
    1.0 / (256.0 * 256.0),
    1.0 / 256.0,
    1.0
  );
  return dot(value, bitShift);
}

float threejs_sample_cube_depth(vec3 direction) {
  return threejs_unpack_depth(texture(u_pass_geo_cube_depth, normalize(direction)));
}

void threejs_get_geo(in vec2 uv, out vec4 geoColor, out float geoDepth, out vec3 geoNormal) {
  geoColor = texture(u_pass_geo_color, uv);
  geoDepth = threejs_unpack_depth(texture(u_pass_geo_depth, uv));
  geoNormal = threejs_geo_normal(uv);
}
