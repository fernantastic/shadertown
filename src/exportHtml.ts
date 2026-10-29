import { createInteraction, KEY_CODES } from "./shaderlibrary/Interaction";
import { UniformParser } from "./shaderlibrary/UniformParser";
import { DEFAULT_TEXTURE_KEY, getAsset, loadDepotTextures, splatSpriteUrl } from "./shaderlibrary/utils/textures";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import type { TweaksFile } from "./shaderlibrary/tweaking/utils";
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

type Archive = Record<string, string | Uint8Array>;

function savedUniforms(shader: string, tweaks: TweaksFile): Record<string, unknown> {
  const parser = new UniformParser(shader);
  const flat: Record<string, unknown> = {};
  function flatten(value: Record<string, unknown>, prefix = ""): void {
    for (const [key, entry] of Object.entries(value)) {
      const path = prefix ? `${prefix} / ${key}` : key;
      if (entry && typeof entry === "object" && !Array.isArray(entry)) flatten(entry as Record<string, unknown>, path);
      else flat[path] = entry;
    }
  }
  flatten(tweaks.baseline?.sketch ?? {});
  if (tweaks.main) flatten(tweaks.variations?.[tweaks.main]?.sketch ?? {});
  const saved: Record<string, unknown> = {};
  for (const meta of parser.metas) {
    const key = `${meta.folder} / ${meta.name}`;
    if (meta.isColor && typeof flat[key] === "string" && /^#[0-9a-f]{6}$/i.test(flat[key] as string)) {
      const hex = flat[key] as string;
      flat[key] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255).concat(1);
    }
    saved[meta.name] = meta.components === 1 ? flat[key] ?? meta.defaultValue[0] : meta.isColor ? (flat[key] as number[] | undefined)?.slice(0, meta.components) ?? meta.defaultValue : meta.defaultValue.map((value, i) => flat[`${key}.${"xyzw"[i]}`] ?? value);
  }
  for (const texture of parser.textures) saved[texture.name] = flat[`${texture.folder} / ${texture.name}`] ?? texture.defaultKey ?? DEFAULT_TEXTURE_KEY;
  return saved;
}

export function sketchExportRuntime(): string {
  return `window.restofusPlayer=function(config){
const canvas=document.getElementById("canvas"),gl=canvas.getContext("webgl2");
const interaction=(${createInteraction.toString()})(canvas,${JSON.stringify(KEY_CODES)});
const {aspect,shader,saved,textures}=config;for(const entry of Object.values(textures)){if(/^\\d+$/.test(entry.url))entry.url=window.restofusAssets[entry.url]}
const vertex="#version 300 es\\nin vec2 p;\\nout vec2 vUV;\\nvoid main(){vUV=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}";
function compile(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s}
const program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,shader));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));gl.useProgram(program);
const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);const position=gl.getAttribLocation(program,"p");gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
const videos=[],locations=new Map(),types=new Map();for(let i=0;i<gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);i++){const u=gl.getActiveUniform(program,i);types.set(u.name.replace(/\\[0\\]$/, ""),u.type)}
function locate(name){if(!locations.has(name))locations.set(name,gl.getUniformLocation(program,name));return locations.get(name)}
function setUniform(name,value){const location=locate(name);if(!location)return;if(Array.isArray(value)){if(value.length===2)gl.uniform2fv(location,value);else if(value.length===3)gl.uniform3fv(location,value);else if(value.length===4)gl.uniform4fv(location,value);else if(value.length===1)gl.uniform1fv(location,value)}else if(typeof value==="number"||typeof value==="boolean"){if([gl.INT,gl.BOOL,gl.SAMPLER_2D,gl.SAMPLER_CUBE].includes(types.get(name)))gl.uniform1i(location,Number(value));else gl.uniform1f(location,Number(value))}}
let start=performance.now(),mouse=[0,0],drag=[0,0],scroll=[0,0],zoomTowardsMouse=[0,0,1],down=0,last=[0,0];function scrollBy(dx,dy,x,y){const oldScale=zoomTowardsMouse[2];scroll[0]+=dx*-.0012;scroll[1]+=dy*-.0012;const newScale=Math.exp(-scroll[1]),r=canvas.getBoundingClientRect(),shortSide=Math.max(1,Math.min(r.width,r.height)),cursor=[(x-r.left-r.width*.5)/shortSide,(r.height*.5-(y-r.top))/shortSide];zoomTowardsMouse[0]+=(cursor[0]-drag[0])*(oldScale-newScale);zoomTowardsMouse[1]+=(cursor[1]-drag[1])*(oldScale-newScale);zoomTowardsMouse[2]=newScale}canvas.addEventListener("pointerdown",e=>{if(!e.isPrimary)return;down=1;last=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId)});canvas.addEventListener("pointerup",()=>down=0);canvas.addEventListener("pointermove",e=>{if(!e.isPrimary)return;const r=canvas.getBoundingClientRect(),shortSide=Math.max(1,Math.min(r.width,r.height));mouse=[(e.clientX-r.left)/r.width,1-(e.clientY-r.top)/r.height];if(down){const dx=e.clientX-last[0],dy=e.clientY-last[1];drag[0]+=dx/shortSide;drag[1]-=dy/shortSide;if(e.pointerType==="touch")scrollBy(last[0]-e.clientX,last[1]-e.clientY,e.clientX,e.clientY);last=[e.clientX,e.clientY]}});canvas.addEventListener("wheel",e=>{const r=canvas.getBoundingClientRect(),lineHeight=parseFloat(getComputedStyle(canvas).lineHeight)||16,scale=e.deltaMode===1?lineHeight:e.deltaMode===2?r.height:1;scrollBy(e.deltaX*scale,e.deltaY*scale,e.clientX,e.clientY);e.preventDefault()},{passive:false});canvas.addEventListener("touchmove",e=>e.preventDefault(),{passive:false});
function resize(){const dpr=devicePixelRatio||1;if(aspect){const height=Math.min(innerHeight,innerWidth/aspect);canvas.width=Math.max(1,Math.round(height*aspect*dpr));canvas.height=Math.max(1,Math.round(height*dpr))}else{canvas.width=Math.max(1,Math.round(innerWidth*dpr));canvas.height=Math.max(1,Math.round(innerHeight*dpr))}}addEventListener("resize",resize);resize();
function frame(now){for(const {image,unit,texture,colorSpace} of videos){if(image.readyState>=2){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.texImage2D(gl.TEXTURE_2D,0,colorSpace==="srgb"?gl.SRGB8_ALPHA8:gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);gl.generateMipmap(gl.TEXTURE_2D)}}interaction.beginFrame();mouse=interaction.position;down=interaction.mouse.some(button=>button.pressed)?1:0;for(const [name,value] of interaction.frame)setUniform(name,value);gl.viewport(0,0,canvas.width,canvas.height);const resolution=[canvas.width,canvas.height];setUniform("u_time",(now-start)/1000);setUniform("u_resolution",resolution);setUniform("u_mouse",mouse);setUniform("u_mouseButton",down);setUniform("u_drag",drag);setUniform("u_scroll",scroll);setUniform("u_zoom_towards_mouse",zoomTowardsMouse);setUniform("u_aspect",canvas.width/canvas.height);setUniform("u_pixelScale",1);for(const name in saved)setUniform(name,saved[name]);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);requestAnimationFrame(frame)}Promise.all(Object.entries(textures).map(async([name,entry],unit)=>{const source=entry.url;let image;if(typeof source==="string"){const video=/\\.(mp4|webm|ogv|mov)(?:[?#]|$)/i.test(source);image=video?document.createElement("video"):new Image();if(/^https?:/i.test(source))image.crossOrigin="anonymous";if(video){image.muted=true;image.loop=true;image.playsInline=true}await new Promise((resolve,reject)=>{if(video)image.onloadeddata=resolve;else image.onload=resolve;image.onerror=()=>reject(new Error("Unable to load texture: "+source));image.src=source});if(video)await image.play()}gl.activeTexture(gl.TEXTURE0+unit);const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);if(image){gl.texImage2D(gl.TEXTURE_2D,0,entry.colorSpace==="srgb"?gl.SRGB8_ALPHA8:gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image)}else{const bytes=Uint8Array.from(atob(source.data),c=>c.charCodeAt(0));gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,source.width,source.height,0,gl.RGBA,gl.HALF_FLOAT,new Uint16Array(bytes.buffer));gl.getExtension("EXT_color_buffer_float")}gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.REPEAT);gl.generateMipmap(gl.TEXTURE_2D);if(image instanceof HTMLVideoElement)videos.push({image,unit,texture,colorSpace:entry.colorSpace});setUniform(name,unit)})).then(()=>{start=performance.now();requestAnimationFrame(frame)}).catch(error=>{document.body.textContent=error.message});

};`;
}

export function sketchExportHtml(title: string, shader: string, tweaks: unknown, aspect: number | null, runtimePath = "player.js", textures: Record<string, { url: string; colorSpace?: string }> = {}): string {
  const payload = tweaks as TweaksFile;
  const config = { shader: expandIncludes(shader), saved: savedUniforms(expandIncludes(shader), payload), aspect: aspect ?? payload.baseline?.aspect ?? null, textures };
  const json = JSON.stringify(config).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark">
<title>${escapeHtml(title)}</title>
<style>html,body{width:100%;height:100%;margin:0;background:#000;overflow:hidden}body{display:flex;align-items:center;justify-content:center}canvas{touch-action:none;display:block;max-width:100%;max-height:100%;object-fit:contain}</style>
<canvas id="canvas"></canvas>
<script src="${runtimePath}"></script>
<script>restofusPlayer(${json});</script>
</html>`;
}

export function createSketchExporter(archive: Archive, liveValues = false) {
  const assets = new Map<string, Promise<{ url: string; colorSpace?: string }>>();
  archive["player.js"] = sketchExportRuntime();
  return async (title: string, shader: string, tweaks: unknown, folder = "", aspect: number | null = null): Promise<void> => {
    await loadDepotTextures();
    const payload = liveValues ? { ...(tweaks as TweaksFile), main: "" } : tweaks as TweaksFile;
    if (payload.baseline?.twoPass || payload.baseline?.frameFeedback) throw new Error(`${title}: standalone export does not support second-pass or previous-frame feedback yet.`);
    const saved = savedUniforms(expandIncludes(shader), payload);
    const textures: Record<string, { url: string; colorSpace?: string }> = {};
    for (const texture of new UniformParser(expandIncludes(shader)).textures) {
      const key = saved[texture.name] as string;
      if (/^https?:/i.test(key)) {
        textures[texture.name] = { url: key };
      } else {
        let asset = assets.get(key);
        if (!asset) {
          const index = assets.size;
          asset = (async () => {
            const url = await splatSpriteUrl(key);
            const response = await fetch(url);
            if (!response.ok) throw new Error(`Unable to export texture ${key}: ${response.status}`);
            const blob = await response.blob();
            let data: string | { width: number; height: number; data: string };
            if (/\.hdr(?:[?#]|$)/i.test(url)) {
              const image = new HDRLoader().parse(await blob.arrayBuffer());
              const flipped = new Uint16Array(image.data.length);
              const stride = image.width * 4;
              for (let y = 0; y < image.height; y++) flipped.set(image.data.subarray(y * stride, (y + 1) * stride), (image.height - y - 1) * stride);
              const bytes = new Uint8Array(flipped.buffer);
              let binary = "";
              for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
              data = { width: image.width, height: image.height, data: btoa(binary) };
            } else data = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(blob);
            });
            const path = `assets/texture-${index}.js`;
            archive[path] = `window.restofusAssets=window.restofusAssets||{};window.restofusAssets[${index}]=${JSON.stringify(data)};`;
            return { url: String(index), colorSpace: getAsset(key)?.colorSpace ?? "data" };
          })();
          assets.set(key, asset);
        }
        textures[texture.name] = await asset;
      }
    }
    const prefix = folder ? "../" : "";
    const scripts = [...new Set(Object.values(textures).filter(entry => /^\d+$/.test(entry.url)).map(entry => entry.url))].map(index => `<script src="${prefix}assets/texture-${index}.js"></script>`).join("\n");
    let html = sketchExportHtml(title, shader, payload, aspect, `${prefix}player.js`, textures);
    html = html.replace(`<script src="${prefix}player.js">`, `${scripts}\n<script src="${prefix}player.js">`);
    archive[`${folder}shader.frag`] = shader;
    archive[`${folder}tweaks.json`] = JSON.stringify(tweaks, null, 2);
    archive[`${folder}index.html`] = html;
  };
}

export function galleryExportHtml(entries: Array<{ title: string; folder: string; thumbnail: boolean }>): string {
  const cards = entries.map(({ title, folder, thumbnail }) => `<a href="${encodeURI(folder)}/index.html">${thumbnail ? `<img src="${encodeURI(folder)}/thumbnail.jpg" alt="">` : `<div></div>`}<strong>${escapeHtml(title)}</strong></a>`).join("");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My Shaders</title>
<style>body{margin:0;padding:2rem;background:#101010;color:#f7f7f2;font:16px system-ui,sans-serif}main{max-width:72rem;margin:auto}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:1rem}a{color:inherit;text-decoration:none;background:#181818;padding-bottom:1rem}img,a>div{display:block;width:100%;aspect-ratio:1;object-fit:cover;background:#000}strong{display:block;padding:0.75rem 1rem 0}</style>
<main><h1>My Shaders</h1><section>${cards}</section></main>
</html>`;
}
