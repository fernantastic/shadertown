import { downloadExportMedia } from "./exportMedia";
import viewerIcons from "./page/css/icons.css?raw";
import { createAudioRuntime, audioSettings } from "./shaderlibrary/utils/audioTextures";
import { createAudioWindow } from "./shaderlibrary/utils/audioWindow";
import { setupTimeControls } from "./shaderlibrary/timeControls";
import { createExportPlayback } from "./exportPlayback";
import { normalizeSketchPlayback, sketchPlaybackFade } from "./shaderlibrary/sketchSettings";
import { sketchFrameSize } from "./shaderlibrary/utils/sketchFraming";
import { includeFiles } from "./shaderlibrary/ShaderCanvas";
import gifDecoderSource from "virtual:export-gif-decoder";
import audioReaderSource from "virtual:export-audio-reader";
import { createExportGif } from "./exportGif";
import viewerVariables from "./page/css/variables.css?raw";
import viewerLayout from "./page/css/layout.css?raw";
import viewerComponents from "./page/css/components.css?raw";
import { createExportPanel } from "./exportPanel";
import { createInteraction, KEY_CODES } from "./shaderlibrary/Interaction";
import { UniformParser } from "./shaderlibrary/UniformParser";
import { DEFAULT_TEXTURE_KEY, getAsset, getPack, loadDepotTextures, resolvePrecise } from "./shaderlibrary/utils/textures";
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

const externalMediaUrl = /^(https?:|\/\/)/i;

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
      const included = includeFiles[`./includes/${match[1]}`] ?? includes[match[1]];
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
      if (entry && typeof entry === "object" && !Array.isArray(entry) && !key.split(" / ").at(-1)!.startsWith("u_audio_")) flatten(entry as Record<string, unknown>, path);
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
  for (const texture of parser.textures) {
    const value = flat[`${texture.folder} / ${texture.name}`] ?? texture.defaultKey;
    saved[texture.name] = texture.name.startsWith("u_audio_") ? audioSettings(value) : value ?? DEFAULT_TEXTURE_KEY;
  }
  return saved;
}

export function sketchExportRuntime(): string {
  return `${gifDecoderSource}\n${audioReaderSource}\nwindow.restofusPlayer=async function(config){
const canvas=document.getElementById("canvas"),gl=canvas.getContext("webgl2");
const interaction=(${createInteraction.toString()})(canvas,${JSON.stringify(KEY_CODES)});
const {aspect,saved,textures}=config;
const audioRuntime=(${createAudioRuntime.toString()})((${createAudioWindow.toString()})(),()=>{},restofusAudioReader.AudioReader);
let shader=config.shader;
if(config.shaderPath){
const loaded=new Map();
async function read(path){if(!loaded.has(path))loaded.set(path,fetch(path).then(response=>{if(!response.ok)throw new Error("Unable to load shader: "+path);return response.text()}));return loaded.get(path)}
async function expand(source,depth=0){if(depth>16)throw new Error("Shader includes exceed maximum depth");let result=[];for(const line of source.split("\\n")){const match=line.match(/^[\\t ]*#\\s*include\\s+["<]([^">]+)[">]/);if(!match){result.push(line);continue}const name=match[1];result.push(await expand(await read(config.includesPath+name.split("/").map(encodeURIComponent).join("/")),depth+1))}return result.join("\\n")}
const root=await read(config.shaderPath);
shader=await expand(/^[\\t ]*#\\s*include\\s+["<]common\\.frag[">]/m.test(root)?root:'#include "common.frag"\\n'+root);
}
const stage=document.getElementById("viewer-stage");
(${createExportPanel.toString()})(config,()=>resize());
const vertex="#version 300 es\\nin vec2 p;\\nout vec2 vUV;\\nvoid main(){vUV=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}";
function decodeHdr(buffer){
const bytes=new Uint8Array(buffer);let cursor=0;
function line(){let value="";while(cursor<bytes.length){const byte=bytes[cursor++];if(byte===10)break;if(byte!==13)value+=String.fromCharCode(byte)}return value}
if(!line().startsWith("#?"))throw new Error("Invalid HDR texture");
let header;do{header=line()}while(header&&cursor<bytes.length);
const size=line().match(/^([+-])Y ([0-9]+) ([+-])X ([0-9]+)$/);if(!size)throw new Error("Unsupported HDR dimensions");
const width=Number(size[4]),height=Number(size[2]),data=new Uint16Array(width*height*4),scanline=new Uint8Array(width*4),bits=new DataView(new ArrayBuffer(4));
function half(value){bits.setFloat32(0,value);const n=bits.getUint32(0),e=((n>>>23)&255)-112,m=n&8388607;if(e>=31)return 31744;if(e<=0)return e < -10?0:((m|8388608)>>> (14-e));return (e<<10)|(m>>>13)}
function take(){if(cursor>=bytes.length)throw new Error("Truncated HDR texture");return bytes[cursor++]}
for(let y=0;y<height;y++){
if(width>=8&&width<=32767&&bytes[cursor]===2&&bytes[cursor+1]===2&&(bytes[cursor+2]&128)===0){
take();take();if((take()<<8|take())!==width)throw new Error("Invalid HDR scanline");
for(let channel=0;channel<4;channel++){let x=0;while(x<width){const count=take();if(!count)throw new Error("Invalid HDR run");const repeat=count>128,length=repeat?count-128:count;if(x+length>width)throw new Error("Invalid HDR run");if(repeat){const value=take();for(let i=0;i<length;i++)scanline[(x++)*4+channel]=value}else{for(let i=0;i<length;i++)scanline[(x++)*4+channel]=take()}}}
}else{for(let i=0;i<scanline.length;i++)scanline[i]=take()}
for(let x=0;x<width;x++){const from=x*4,to=((size[1]==="-"?height-1-y:y)*width+(size[3]==="+"?x:width-1-x))*4,scale=scanline[from+3]?Math.pow(2,scanline[from+3]-136):0;for(let c=0;c<3;c++)data[to+c]=half(scanline[from+c]*scale);data[to+3]=15360}
}
return {width,height,data};
}
function compile(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s}
const program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,shader));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));gl.useProgram(program);
const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);const position=gl.getAttribLocation(program,"p");gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
const gifs=[],videos=[],locations=new Map(),types=new Map();for(let i=0;i<gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);i++){const u=gl.getActiveUniform(program,i);types.set(u.name.replace(/\\[0\\]$/, ""),u.type)}
function locate(name){if(!locations.has(name))locations.set(name,gl.getUniformLocation(program,name));return locations.get(name)}
function setUniform(name,value){const location=locate(name);if(!location)return;if(Array.isArray(value)){if(value.length===2)gl.uniform2fv(location,value);else if(value.length===3)gl.uniform3fv(location,value);else if(value.length===4)gl.uniform4fv(location,value);else if(value.length===1)gl.uniform1fv(location,value)}else if(typeof value==="number"||typeof value==="boolean"){if([gl.INT,gl.BOOL,gl.SAMPLER_2D,gl.SAMPLER_CUBE].includes(types.get(name)))gl.uniform1i(location,Number(value));else gl.uniform1f(location,Number(value))}}
const playback=(${createExportPlayback.toString()})(config,{audioRuntime,setupTimeControls:${setupTimeControls.toString()},normalizeSketchPlayback:${normalizeSketchPlayback.toString()},sketchPlaybackFade:${sketchPlaybackFade.toString()},usesCombinedAudio:locate("u_audio_all")!==null},gl,setUniform);
const bindings=[];
const presentProgram=gl.createProgram();gl.attachShader(presentProgram,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(presentProgram,compile(gl.FRAGMENT_SHADER,"#version 300 es\\nprecision highp float;in vec2 vUV;uniform sampler2D image;uniform float fade;out vec4 fragColor;void main(){fragColor=vec4(texture(image,vUV).rgb*fade,1.0);}"));gl.linkProgram(presentProgram);
const presentTexture=gl.createTexture(),presentFbo=gl.createFramebuffer();let presentWidth=0,presentHeight=0;
function target(){if(!playback.settings.fadeInOut){gl.bindFramebuffer(gl.FRAMEBUFFER,null);return}gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,presentTexture);if(presentWidth!==canvas.width||presentHeight!==canvas.height){presentWidth=canvas.width;presentHeight=canvas.height;gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,presentWidth,presentHeight,0,gl.RGBA,gl.UNSIGNED_BYTE,null);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)}gl.bindFramebuffer(gl.FRAMEBUFFER,presentFbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,presentTexture,0)}
function present(){if(!playback.settings.fadeInOut)return;gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.useProgram(presentProgram);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,presentTexture);gl.uniform1i(gl.getUniformLocation(presentProgram,"image"),0);gl.uniform1f(gl.getUniformLocation(presentProgram,"fade"),playback.fade());gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.useProgram(program)}
let mouse=[0,0],drag=[0,0],scroll=[0,0],zoomTowardsMouse=[0,0,1],down=0,last=[0,0];function scrollBy(dx,dy,x,y){const oldScale=zoomTowardsMouse[2];scroll[0]+=dx*-.0012;scroll[1]+=dy*-.0012;const newScale=Math.exp(-scroll[1]),r=canvas.getBoundingClientRect(),shortSide=Math.max(1,Math.min(r.width,r.height)),cursor=[(x-r.left-r.width*.5)/shortSide,(r.height*.5-(y-r.top))/shortSide];zoomTowardsMouse[0]+=(cursor[0]-drag[0])*(oldScale-newScale);zoomTowardsMouse[1]+=(cursor[1]-drag[1])*(oldScale-newScale);zoomTowardsMouse[2]=newScale}canvas.addEventListener("pointerdown",e=>{if(!e.isPrimary)return;down=1;last=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId)});canvas.addEventListener("pointerup",()=>down=0);canvas.addEventListener("pointermove",e=>{if(!e.isPrimary)return;const r=canvas.getBoundingClientRect(),shortSide=Math.max(1,Math.min(r.width,r.height));mouse=[(e.clientX-r.left)/r.width,1-(e.clientY-r.top)/r.height];if(down){const dx=e.clientX-last[0],dy=e.clientY-last[1];drag[0]+=dx/shortSide;drag[1]-=dy/shortSide;if(e.pointerType==="touch")scrollBy(last[0]-e.clientX,last[1]-e.clientY,e.clientX,e.clientY);last=[e.clientX,e.clientY]}});canvas.addEventListener("wheel",e=>{const r=canvas.getBoundingClientRect(),lineHeight=parseFloat(getComputedStyle(canvas).lineHeight)||16,scale=e.deltaMode===1?lineHeight:e.deltaMode===2?r.height:1;scrollBy(e.deltaX*scale,e.deltaY*scale,e.clientX,e.clientY);e.preventDefault()},{passive:false});canvas.addEventListener("touchmove",e=>e.preventDefault(),{passive:false});
function resize(){const size=(${sketchFrameSize.toString()})(stage.clientWidth,stage.clientHeight,aspect,devicePixelRatio||1);canvas.width=size.width;canvas.height=size.height}addEventListener("resize",resize);resize();
function frame(now){gl.useProgram(program);const time=playback.tick(now);for(const {animation,unit,texture,colorSpace} of gifs){if(animation.update(time)){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,colorSpace==="srgb"?gl.SRGB8_ALPHA8:gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,animation.frame);gl.generateMipmap(gl.TEXTURE_2D)}}for(const {image,unit,texture,colorSpace} of videos){if(image.readyState>=1&&!image.seeking){const target=Number.isFinite(image.duration)&&image.duration>0?time%image.duration:time;if(Math.abs(image.currentTime-target)>(playback.playing?0.1:0.01))image.currentTime=target}if(playback.playing&&image.paused)void image.play().catch(()=>{});else if(!playback.playing&&!image.paused)image.pause();if(image.readyState>=2){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,colorSpace==="srgb"?gl.SRGB8_ALPHA8:gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);gl.generateMipmap(gl.TEXTURE_2D)}}target();for(const item of bindings){gl.activeTexture(gl.TEXTURE0+item.unit);gl.bindTexture(gl.TEXTURE_2D,item.texture);setUniform(item.name,item.unit)}for(const item of [...playback.audio.values(),...(playback.combined?[playback.combined]:[])]){gl.activeTexture(gl.TEXTURE0+item.unit);gl.bindTexture(gl.TEXTURE_2D,item.texture);setUniform(item.name,item.unit)}interaction.beginFrame();mouse=interaction.position;down=interaction.mouse.some(button=>button.pressed)?1:0;for(const [name,value] of interaction.frame)setUniform(name,value);gl.viewport(0,0,canvas.width,canvas.height);const resolution=[canvas.width,canvas.height];setUniform("u_time",time);setUniform("u_duration",config.duration??120);setUniform("u_resolution",resolution);setUniform("u_mouse",mouse);setUniform("u_mouseButton",down);setUniform("u_drag",drag);setUniform("u_scroll",scroll);setUniform("u_zoom_towards_mouse",zoomTowardsMouse);setUniform("u_aspect",canvas.width/canvas.height);setUniform("u_pixelScale",1);for(const name in saved)setUniform(name,saved[name]);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);present();requestAnimationFrame(frame)}Promise.allSettled(Object.entries(textures).map(async([name,entry],unit)=>{if(entry.audio){playback.addAudio(name,entry,unit);return}const texture=gl.createTexture();bindings.push({name,unit,texture});gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([0,0,0,0]));gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);setUniform(name,unit);const source=entry.url;let image,hdr,animation;if(/\\.gif(?:[?#]|$)/i.test(source)){const response=await fetch(source);if(!response.ok)throw new Error("Unable to load texture: "+source);animation=(${createExportGif.toString()})(await response.arrayBuffer(),restofusGifCodec);animation.update(playback.time);image=animation.frame}else if(entry.hdr||/\\.hdr(?:[?#]|$)/i.test(source)){const response=await fetch(source);if(!response.ok)throw new Error("Unable to load texture: "+source);hdr=decodeHdr(await response.arrayBuffer())}else{const video=/\\.(mp4|webm|ogv|mov)(?:[?#]|$)/i.test(source);image=video?document.createElement("video"):new Image();if(/^https?:/i.test(source))image.crossOrigin="anonymous";if(video){image.muted=true;image.loop=true;image.playsInline=true}await new Promise((resolve,reject)=>{if(video)image.onloadeddata=resolve;else image.onload=resolve;image.onerror=()=>reject(new Error("Unable to load texture: "+source));image.src=source});if(video)await image.play()}gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);if(image){gl.texImage2D(gl.TEXTURE_2D,0,entry.colorSpace==="srgb"?gl.SRGB8_ALPHA8:gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image)}else{gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,hdr.width,hdr.height,0,gl.RGBA,gl.HALF_FLOAT,hdr.data);gl.getExtension("EXT_color_buffer_float")}gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.REPEAT);gl.generateMipmap(gl.TEXTURE_2D);if(animation)gifs.push({animation,unit,texture,colorSpace:entry.colorSpace});if(image instanceof HTMLVideoElement)videos.push({image,unit,texture,colorSpace:entry.colorSpace});setUniform(name,unit)})).then(results=>{for(const result of results)if(result.status==="rejected")console.warn("Texture unavailable; continuing to render the sketch.",result.reason)});requestAnimationFrame(frame);

};`;
}

export function sketchExportHtml(title: string, shader: string, tweaks: unknown, aspect: number | null, runtimePath = "player.js", textures: Record<string, { url: string; colorSpace?: string; hdr?: boolean; audio?: ReturnType<typeof audioSettings> }> = {}, externalIncludes = false): string {
  const payload = tweaks as TweaksFile;
  const parser = new UniformParser(expandIncludes(shader));
  const controls = parser.metas.filter(meta => !meta.runtime);
  const saved = savedUniforms(expandIncludes(shader), payload);
  for (const [name, entry] of Object.entries(textures)) saved[name] = entry.audio ?? entry.url;
  const audioCount = parser.textures.filter(texture => texture.name.startsWith("u_audio_") && audioSettings(textures[texture.name]?.audio ?? saved[texture.name]).source).length;
  const config = { controls, title, audioCount, playback: normalizeSketchPlayback(payload.baseline), duration: normalizeSketchPlayback(payload.baseline).duration, ...(externalIncludes ? { shaderPath: "shader.frag", includesPath: "includes/" } : { shader: expandIncludes(shader) }), saved, aspect: aspect ?? payload.baseline?.aspect ?? null, textures };
  const json = JSON.stringify(config).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${runtimePath.replace(/player\.js$/, "viewer.css")}">
<body class="export-viewer"><div id="viewport-column"><main id="viewer-stage"><canvas id="canvas"></canvas></main>
<div id="timecontrols-panel" role="group" aria-label="Playback controls">
<button id="timecontrols-restart" type="button" title="Restart playback" aria-label="Restart playback"><span class="timecontrols-restart-icon" aria-hidden="true"></span></button>
<button id="timecontrols-play" type="button" title="Pause playback" aria-label="Pause playback"><span aria-hidden="true">&#10074;&#10074;</span></button>
<input id="timecontrols-seek" type="range" min="0" max="${config.duration}" step="0.01" value="0" aria-label="Seek playback">
<small><output id="timecontrols-time"></output></small>
<button id="timecontrols-mute" type="button" title="Mute audio" aria-label="Mute audio"><span aria-hidden="true">&#9834;</span></button>
<button id="timecontrols-fullscreen" type="button" title="Fullscreen" aria-label="Fullscreen"><span aria-hidden="true">&#9974;</span></button>
</div></div></body>
<script src="${runtimePath}"></script>
<script>restofusPlayer(${json});</script>
</html>`;
}

export function createSketchExporter(archive: Archive, liveValues = false, onWarning?: (warning: string) => void) {
  const warnings: string[] = [];
  const assets = new Map<string, Promise<{ url: string; colorSpace?: string; hdr?: boolean }>>();
  const media = new Map<string, Promise<string>>();
  const originalURLs: Record<string, string[]> = {};
  const tweakSources: Record<string, Record<string, string>> = {};
  function writeMetadata(): void {
    archive["export-metadata.json"] = JSON.stringify({ originalURLs, tweakSources }, null, 2);
  }
  function packageMedia(source: string, audio: boolean): Promise<string> {
    const key = `${audio ? "audio" : "texture"}:${source}`;
    let asset = media.get(key);
    if (!asset) {
      asset = (async () => {
        const { bytes, extension } = await downloadExportMedia(source, audio);
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        const path = `assets/${audio ? "audio" : "texture"}-${hash}.${extension}`;
        archive[path] = bytes;
        if (externalMediaUrl.test(source)) (originalURLs[path] ??= []).push(source);
        return path;
      })();
      media.set(key, asset);
    }
    return asset;
  }
  archive["player.js"] = sketchExportRuntime();
  const selectors = ["#viewport-column", "#timecontrols-panel", "#timecontrols-panel > button", "#timecontrols-seek", ".playback-start", "#canvas:fullscreen"];
  const shared = `${viewerLayout}\n${viewerComponents}\n${viewerIcons}`.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g);
  const playbackStyles = [...shared].filter(match => match[1].split(",").some(selector => selectors.includes(selector.trim()) || selector.trim().startsWith(".playback-start"))).map(match => match[0]).join("\n");
  archive["viewer.css"] = [...[viewerVariables, viewerLayout, viewerComponents].map(source => source.slice(source.indexOf("@layer export-viewer"))), playbackStyles, viewerIcons.match(/\.timecontrols-restart-icon\s*\{[^}]*\}/)?.[0] ?? ""].join("\n");
  archive["README.txt"] = "Serve this folder with a local web server, for example: python -m http.server 8000\nThen open http://localhost:8000 in your browser.\n";
  return async (title: string, shader: string, tweaks: unknown, folder = "", aspect: number | null = null, creator = "Unknown"): Promise<void> => {
    await loadDepotTextures();
    const payload = liveValues ? { ...(tweaks as TweaksFile), main: "" } : tweaks as TweaksFile;
    if (payload.baseline?.twoPass || payload.baseline?.frameFeedback) {
      const warning = `${title}: standalone export does not support second-pass or previous-frame feedback yet. The sketch is included, but may look different.`;
      warnings.push(warning);
      archive["export-warnings.txt"] = warnings.join("\n");
      onWarning?.(warning);
    }
    const expandedShader = expandIncludes(shader);
    const saved = savedUniforms(expandedShader, payload);
    const uniforms = new UniformParser(expandedShader).textures;
    const uniformKinds = new Map(uniforms.map(({ folder, name }) => [`${folder} / ${name}`, name.startsWith("u_audio_")] as const));
    const textures: Record<string, { url: string; colorSpace?: string; hdr?: boolean; audio?: ReturnType<typeof audioSettings> }> = {};
    const usedAssets = new Set<string>();
    const prefix = folder ? "../" : "";
    for (const texture of uniforms) {
      if (texture.name.startsWith("u_audio_")) {
        const audio = audioSettings(saved[texture.name]);
        const external = externalMediaUrl.test(audio.source);
        if (external || /^(data:|blob:)/i.test(audio.source)) {
          audio.source = prefix + await packageMedia(audio.source, true);
        }
        if (external) usedAssets.add(audio.source);
        textures[texture.name] = { url: audio.source, audio };
        continue;
      }
      const key = saved[texture.name] as string;
      if (externalMediaUrl.test(key)) {
        textures[texture.name] = { url: prefix + await packageMedia(key, false) };
        usedAssets.add(textures[texture.name].url);
      } else {
        usedAssets.add(key);
        let asset = assets.get(key);
        if (!asset) {
          asset = (async () => {
            const url = await resolvePrecise(key);
            if (!url) throw new Error(`Unable to resolve texture ${key}`);
            const response = await fetch(url);
            if (!response.ok) throw new Error(`Unable to export texture ${key}: ${response.status}`);
            const parts = key.replace(/\\/g, "/").split("/");
            if (parts.some(part => !part || part === "." || part === "..") || /^[a-z]+:/i.test(key)) throw new Error(`Invalid library texture path: ${key}`);
            const path = `assets/${parts.join("/")}`;
            archive[path] = new Uint8Array(await response.arrayBuffer());
            return { url: path, colorSpace: getAsset(key)?.colorSpace ?? "data", hdr: /\.hdr(?:[?#]|$)/i.test(url) };
          })();
          assets.set(key, asset);
        }
        const entry = await asset;
        textures[texture.name] = { ...entry, url: `${folder ? "../" : ""}${entry.url.split("/").map(encodeURIComponent).join("/")}` };
      }
    }
    const copied = new Set<string>();
    const copyIncludes = (source: string, depth = 0) => {
      for (const match of source.matchAll(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/gm)) {
        const name = match[1];
        if (copied.has(name)) continue;
        if (depth > 16) throw new Error("Shader includes exceed maximum depth");
        if (name.split(/[\\/]/).some(part => !part || part === "." || part === "..") || name.includes(":")) throw new Error(`Invalid shader include path: ${name}`);
        const content = includeFiles[`./includes/${name}`] ?? includes[name];
        if (content === undefined) throw new Error(`Unable to export shader include: ${name}`);
        copied.add(name);
        archive[`${folder}includes/${name}`] = content;
        copyIncludes(content, depth + 1);
      }
    };
    copyIncludes(`#include "common.frag"\n${shader}`);
    const html = sketchExportHtml(title, shader, payload, aspect, `${prefix}player.js`, textures, true);
    const exportedTweaks = structuredClone(tweaks as TweaksFile);
    const tweaksPath = `${folder}tweaks.json`;
    const conversions: Record<string, string> = {};
    const pointerPart = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
    async function rewriteSources(values: Record<string, unknown>, pointer: string, parent = ""): Promise<void> {
      for (const [key, value] of Object.entries(values)) {
        const uniformPath = parent ? `${parent} / ${key}` : key;
        const valuePointer = `${pointer}/${pointerPart(key)}`;
        const isAudio = uniformKinds.get(uniformPath);
        if (isAudio === undefined) {
          if (value && typeof value === "object" && !Array.isArray(value)) {
            await rewriteSources(value as Record<string, unknown>, valuePointer, uniformPath);
          }
          continue;
        }
        const settings = isAudio && value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
        const source = settings ? settings.source : value;
        if (typeof source !== "string" || !externalMediaUrl.test(source)) continue;
        const local = prefix + await packageMedia(source, isAudio);
        conversions[settings ? `${valuePointer}/source` : valuePointer] = source;
        if (settings) settings.source = local;
        else values[key] = local;
      }
    }
    await rewriteSources(exportedTweaks.baseline?.sketch ?? {}, "/baseline/sketch");
    for (const [name, variation] of Object.entries(exportedTweaks.variations ?? {})) {
      await rewriteSources(variation.sketch ?? {}, `/variations/${pointerPart(name)}/sketch`);
    }
    if (Object.keys(conversions).length) tweakSources[tweaksPath] = conversions;
    if (Object.keys(originalURLs).length) writeMetadata();
    archive[`${folder}shader.frag`] = shader;
    archive[tweaksPath] = JSON.stringify(exportedTweaks, null, 2);
    archive[`${folder}index.html`] = html;
    const credits = [`Sketch: ${title}`, `Created by: ${creator}`, "", "Third party content:"];
    const packs = new Map<ReturnType<typeof getPack>, string[]>();
    for (const key of usedAssets) {
      const normalizedKey = key.replace(/\.(webp|avif|jpe?g)$/i, ".png");
      const pack = getPack(normalizedKey) ?? getPack(`${normalizedKey}.png`);
      const files = packs.get(pack) ?? [];
      files.push(key);
      packs.set(pack, files);
    }
    if (!packs.size) credits.push("None");
    for (const [pack, files] of packs) {
      if (pack) {
        const attribution = [pack.title, pack.author, `License ${pack.license || "unspecified"}`].filter(Boolean).join(", ");
        credits.push("", `- ${attribution}.${pack.url ? ` (${pack.url})` : ""}`);
        if (pack.requiresNotice) credits.push(pack.requiresNotice);
      } else {
        credits.push("", "- Other assets, license unknown.");
      }
      credits.push("  Files:", ...files.map(file => `  - ${file}`));
    }
    archive[`${folder}credits.txt`] = `${credits.join("\n")}\n`;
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
