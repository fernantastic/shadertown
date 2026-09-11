void main() {
  float alpha = u_opacity * vOpacityScale * vLifeAlpha;
  if (u_use_map > 0.5) {
      vec2 uv = getRotatedAndScaledUV(gl_PointCoord);
      alpha *= getPointCoverage(u_map,uv, u_alpha_clip, u_pixel_scale, u_alpha_only);
      if ( alpha < 0.1)
          discard;
  }
  gl_FragColor = vec4(u_color * vColor, alpha);
}
