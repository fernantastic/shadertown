varying vec3 vNormal;

void main() {
  vec3 n = normalize(vNormal);
  gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
}
