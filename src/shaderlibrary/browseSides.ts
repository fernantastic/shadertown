import browseSidesFrag from "../shaders/browse_sides.frag?raw";

export function initBrowseSides(): void {
  const vertex = `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;
  const canvases = document.querySelectorAll<HTMLCanvasElement>("#browse-side-left canvas, #browse-side-right canvas");
  if (!canvases.length) return;
  if (!canvases[0].clientWidth) {
    matchMedia("(max-width: 900px)").addEventListener("change", initBrowseSides, { once: true });
    return;
  }
  const resize = (canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) => {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.floor(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
  };
  let mouseX = 0.5;
  let mouseY = 0.5;
  window.addEventListener("pointermove", (event) => {
    mouseX = event.clientX / window.innerWidth;
    mouseY = 1 - event.clientY / window.innerHeight;
  });
  const programs = Array.from(canvases).map((canvas) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) return null;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
      return shader;
    };
    const program = gl.createProgram();
    const vert = compile(gl.VERTEX_SHADER, vertex);
    const frag = compile(gl.FRAGMENT_SHADER, `#version 300 es\n${browseSidesFrag}`);
    if (!program || !vert || !frag) return null;
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_position");
    const resolution = gl.getUniformLocation(program, "u_resolution");
    const time = gl.getUniformLocation(program, "u_time");
    const mouse = gl.getUniformLocation(program, "u_mouse");
    return { canvas, gl, program, position, resolution, time, mouse };
  }).filter((value): value is NonNullable<typeof value> => value !== null);
  if (!programs.length) return;
  const start = performance.now();
  const draw = (now: number) => {
    for (const { canvas, gl, program, position, resolution, time, mouse } of programs) {
      if (!canvas.clientWidth) continue;
      resize(canvas, gl);
      gl.useProgram(program);
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(resolution, canvas.width, canvas.height);
      gl.uniform1f(time, (now - start) / 1000);
      gl.uniform2f(mouse, mouseX, mouseY);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}
