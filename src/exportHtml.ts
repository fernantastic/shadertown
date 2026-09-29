const includeSources = import.meta.glob("./shaderlibrary/includes/*.frag", {
  query: "?raw",
  eager: true,
  import: "default",
}) as Record<string, string>;

const includes: Record<string, string> = {};
for (const [path, content] of Object.entries(includeSources)) {
  includes[path.split("/").pop()!] = content;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

/**
 * Resolve `#include` the way ShaderCanvas.preprocessShader does, so an export
 * compiles as the app compiles it: common.frag is prepended unless the source
 * asks for it itself, and every directive expands recursively.
 */
function expandIncludes(source: string, depth = 0): string {
  if (depth === 0 && !/^\s*#include\s+["<]common\.frag[">]/m.test(source)) {
    source = `#include "common.frag"\n${source}`;
  }
  return source
    .split("\n")
    .map((line) => {
      const match = line.match(/^\s*#include\s+["<]([^">]+)[">]/);
      if (!match) return line;
      const included = includes[match[1]];
      if (included === undefined) return `// #include "${match[1]}" NOT FOUND`;
      if (depth >= 16) return `// #include "${match[1]}" TOO DEEP`;
      return expandIncludes(included, depth + 1);
    })
    .join("\n");
}

export function sketchExportHtml(title: string, shader: string, tweaks: unknown, aspect: number | null, thumbnail = "thumbnail.jpg"): string {
  const fragment = expandIncludes(shader);
  const aspectValue = aspect && Number.isFinite(aspect) ? aspect : null;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark">
<title>${escapeHtml(title)}</title>
<style>html,body{width:100%;height:100%;margin:0;background:#000;overflow:hidden}canvas{display:block;width:100vw;height:100vh;object-fit:contain}</style>
<canvas id="canvas"></canvas>
<script>
const canvas=document.getElementById("canvas"),gl=canvas.getContext("webgl2");
const aspect=${aspectValue},shader=${JSON.stringify(fragment)},uniforms=${JSON.stringify(tweaks)};
const vertex="#version 300 es\\nin vec2 p;\\nout vec2 vUV;\\nvoid main(){vUV=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}";
function compile(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s}
const program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,shader));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));gl.useProgram(program);
const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);const position=gl.getAttribLocation(program,"p");gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
const AXES=["x","y","z","w"];
function values(){const sketch=uniforms&&uniforms.baseline&&uniforms.baseline.sketch;if(!sketch)return{};const out={};for(const key in sketch){const m=key.match(/^.+ \\/ ([A-Za-z_]\\w*)(?:\\.([xyzw]))?$/);if(!m)continue;const value=sketch[key];if(m[2]===undefined){out[m[1]]=value}else{const vec=out[m[1]]||(out[m[1]]=[]);vec[AXES.indexOf(m[2])]=value}}return out}
const saved=values(),locations=new Map();
function locate(name){if(!locations.has(name))locations.set(name,gl.getUniformLocation(program,name));return locations.get(name)}
function setUniform(name,value){const location=locate(name);if(!location)return;if(Array.isArray(value)){if(value.length===2)gl.uniform2fv(location,value);else if(value.length===3)gl.uniform3fv(location,value);else if(value.length===4)gl.uniform4fv(location,value);else if(value.length===1)gl.uniform1fv(location,value)}else if(typeof value==="number")gl.uniform1f(location,value)}
let start=performance.now(),mouse=[0,0],drag=[0,0],down=0,last=[0,0];canvas.addEventListener("pointerdown",e=>{down=1;last=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId)});canvas.addEventListener("pointerup",()=>down=0);canvas.addEventListener("pointermove",e=>{const r=canvas.getBoundingClientRect();mouse=[(e.clientX-r.left)/r.width,1-(e.clientY-r.top)/r.height];if(down){drag[0]+=(e.clientX-last[0])/r.width;drag[1]-=(e.clientY-last[1])/r.height;last=[e.clientX,e.clientY]}});
function resize(){const dpr=devicePixelRatio||1;if(aspect){const r=Math.min(innerWidth/innerHeight,aspect);canvas.width=Math.max(1,Math.round(innerHeight*r*dpr));canvas.height=Math.max(1,Math.round(innerHeight*dpr))}else{canvas.width=Math.max(1,Math.round(innerWidth*dpr));canvas.height=Math.max(1,Math.round(innerHeight*dpr))}}addEventListener("resize",resize);resize();
function frame(now){gl.viewport(0,0,canvas.width,canvas.height);const resolution=[canvas.width,canvas.height];setUniform("u_time",(now-start)/1000);setUniform("u_resolution",resolution);setUniform("u_mouse",mouse);setUniform("u_mouseButton",down);setUniform("u_drag",drag);setUniform("u_aspect",aspect);setUniform("u_pixelScale",1);for(const name in saved)setUniform(name,saved[name]);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);requestAnimationFrame(frame)}requestAnimationFrame(frame);
</script>
</html>`;
}

export function galleryExportHtml(entries: Array<{ title: string; folder: string; thumbnail: boolean }>): string {
  const cards = entries.map(({ title, folder, thumbnail }) => `<a href="${encodeURI(folder)}/index.html"><${thumbnail ? `img src="${encodeURI(folder)}/thumbnail.jpg" alt=""` : `div`}><strong>${escapeHtml(title)}</strong></${thumbnail ? "img" : "div"}></a>`).join("");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My Shaders</title>
<style>body{margin:0;padding:2rem;background:#101010;color:#f7f7f2;font:16px system-ui,sans-serif}main{max-width:72rem;margin:auto}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:1rem}a{color:inherit;text-decoration:none;background:#181818;padding-bottom:1rem}img,a>div{display:block;width:100%;aspect-ratio:1;object-fit:cover;background:#000}strong{display:block;padding:0.75rem 1rem 0}</style>
<main><h1>My Shaders</h1><section>${cards}</section></main>
</html>`;
}
