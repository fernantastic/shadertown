varying float vDepth;

void main() {
  gl_FragColor = packDepthToRGBA(vDepth);
}
