import { once } from 'node:events';
import { verifyExportMedia } from './verify-export-media.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const dist = resolve('dist');
let server;
if (!process.env.BASE_URL) {
  await readFile(join(dist,'index.html'));
  server = createServer(async (request,response) => {
    try {
      const pathname=decodeURIComponent(new URL(request.url,'http://localhost').pathname);
      if (pathname === '/fixture-large.png') {
        response.setHeader('Content-Type', 'image/png');
        response.write(gray);
        const chunk = Buffer.alloc(1024 * 1024);
        for (let i = 0; i < 257 && !response.destroyed; i++) {
          if (!response.write(chunk)) {
            const drain = new AbortController();
            const stop = () => drain.abort();
            response.once('close', stop);
            try { await once(response, 'drain', { signal: drain.signal }); }
            catch (cause) { if (!response.destroyed) throw cause; }
            finally { response.off('close', stop); }
          }
        }
        response.end();
        return;
      }
      const file=pathname.includes('.')?resolve(dist,`.${pathname}`):join(dist,'index.html');
      assert(file.startsWith(dist));
      const types={js:'text/javascript',css:'text/css',html:'text/html',png:'image/png',jpg:'image/jpeg',woff2:'font/woff2',wasm:'application/wasm'};
      response.setHeader('Content-Type',types[file.split('.').at(-1)]??'application/octet-stream');
      response.end(await readFile(file));
    } catch {response.statusCode=404;response.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
}
const base = process.env.BASE_URL ?? `http://127.0.0.1:${server.address().port}`;
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const output = resolve('playwright/export-regression');
await mkdir(output, { recursive: true });
const exportedServer=createServer(async(request,response)=>{
  try {
    const file=resolve(output,`.${decodeURIComponent(new URL(request.url,'http://localhost').pathname)}`);
    assert(file.startsWith(output+sep));
    const types={js:'text/javascript',css:'text/css',html:'text/html',json:'application/json',png:'image/png',svg:'image/svg+xml',hdr:'application/octet-stream',gif:'image/gif',webm:'video/webm'};
    response.setHeader('Content-Type',types[file.split('.').at(-1)]??'application/octet-stream');
    const data = await readFile(file);
    const supportsRanges = !/\/demo-gallery\/demos\/[^/]+\/assets\/audio-/.test(file.replaceAll('\\','/'));
    const range = supportsRanges && request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if (supportsRanges) response.setHeader('Accept-Ranges', 'bytes');
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      if (start > end) {
        response.writeHead(416, {'Content-Range': `bytes */${data.length}`}).end();
        return;
      }
      response.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1});
      response.end(data.subarray(start, end + 1));
      return;
    }
    response.setHeader('Content-Length', data.length);
    response.end(data);
  } catch {response.statusCode=404;response.end();}
});
await new Promise(resolve=>exportedServer.listen(0,'127.0.0.1',resolve));
const exportedOrigin=`http://127.0.0.1:${exportedServer.address().port}`;
const exportedUrl=file=>`${exportedOrigin}/${relative(output,file).split(sep).map(encodeURIComponent).join('/')}`;
function crc(bytes) { let c = 0xffffffff; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (c ^ 0xffffffff) >>> 0; }
function chunk(type, bytes) { const name = Buffer.from(type), header = Buffer.alloc(4), checksum = Buffer.alloc(4); header.writeUInt32BE(bytes.length); checksum.writeUInt32BE(crc(Buffer.concat([name, bytes]))); return Buffer.concat([header, name, bytes, checksum]); }
function png(r, g, b) { const h = Buffer.alloc(13); h.writeUInt32BE(2); h.writeUInt32BE(2, 4); h[8] = 8; h[9] = 6; return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', h), chunk('IDAT', deflateSync(Buffer.from([0,r,g,b,255,r,g,b,255,0,r,g,b,255,r,g,b,255]))), chunk('IEND', Buffer.alloc(0))]); }
const gray = png(128, 128, 128), blue = png(0, 0, 255);
const hdr = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 2\n'), Buffer.from(Array(4).fill([128,0,0,129]).flat())]);
const textureKey = 'export-regression/gray.png';
const shader = `#include "noise.frag"\nuniform sampler2D u_tex;\nuniform float u_gain; // 0.9\nuniform int u_mode; // 1 [0, 4]\nuniform vec2 u_offset; // (0.1, 0.2)\nuniform vec3 u_col; // (1.0, 1.0, 1.0)\nvoid main(){vec3 c=texture(u_tex,vUV).rgb*(1.0+cnoise(vec2(0.0)));fragColor=vec4(c.r*u_gain,c.g*u_offset.y,float(u_mode)/4.0,1.0);}`;
const tweaks = { main: 'chosen', baseline: { aspect: 2, sketch: { Uniforms: { u_tex: textureKey, u_gain: 0.2, u_mode: 1, 'u_offset.x': 0.1, 'u_offset.y': 0.5, u_col: '#4080ff' } } }, variations: { chosen: { sketch: { Uniforms: { u_gain: 0.5, u_mode: 3 } } } } };
tweaks.variations.chosen.sketch.Uniforms = { ...tweaks.baseline.sketch.Uniforms, ...tweaks.variations.chosen.sketch.Uniforms };
const make = (id, title, source = shader, settings = tweaks) => ({ id, title, shader: source, tweaks: settings, owned: true, editable: true, manageable: true, ownerName: 'Export Test', category: '', visibility: 'private', editableBy: 'only_me', purpose: null, room: null, isDraft: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), savedAt: new Date().toISOString(), thumbnailUrl: '', provenance: [] });
const sketches = [make('export-a', 'Same title'), make('export-b', 'Same title'), make('export-url', 'URL texture', shader, { ...tweaks, baseline: { ...tweaks.baseline, sketch: { Uniforms: { ...tweaks.baseline.sketch.Uniforms, u_tex: `${base}/fixture-url.png` } } } })];
const demos = [];
sketches[2].tweaks = structuredClone(sketches[2].tweaks);
sketches[2].tweaks.variations.chosen.sketch.Uniforms.u_tex = `${base}/fixture-url.png`;
sketches[2].note = 'First line of shader notes.\nSecond line.';
sketches[2].thumbnailUrl = `${base}/fixture-url.png`;
const streamSketch = structuredClone(sketches[2]);
let failTexture = false, failSketchId = "", slow = false, libraryFetches = 0;
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }).catch(error=>{server?.close();exportedServer.close();throw error;});
const context = await browser.newContext({ viewport: { width: 640, height: 480 }, acceptDownloads: true });
await context.addInitScript(() => { Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true }); });
await context.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.pathname === '/fixture-gray.png') { if (route.request().method() === 'GET') libraryFetches++; return failTexture ? route.fulfill({status:503,body:'Unavailable'}) : route.fulfill({contentType:'image/png',body:gray}); }
  if (url.pathname === '/fixture.hdr') return route.fulfill({contentType:'application/octet-stream',body:hdr});
  if (url.pathname === '/fixture-sized.png' && route.request().method() === 'HEAD') {
    return route.fulfill({ contentType: 'image/png', headers: { 'content-length': String(80_000_000) } });
  }
  if (url.pathname === '/fixture-url.png') return route.fulfill({contentType:'image/png',body:blue,headers:{'access-control-allow-origin':'*'}});
  if (!url.pathname.startsWith('/api/')) return route.continue();
  let body = {};
  if (url.pathname === '/api/auth/me') body = {user:{username:'export-test',displayName:'Export Test',role:'student',className:'',sectionId:null}};
  else if (url.pathname === '/api/sketches') body = { sketches };
  else if (url.pathname === '/api/demos') body = { demos };
  else if (url.pathname.startsWith('/api/demos/')) body = {demo:demos.find(demo=>demo.id === url.pathname.split('/').at(-1))};
  else if (url.pathname === '/api/sketches/unavailable' || failSketchId && url.pathname === `/api/sketches/${failSketchId}`) return route.fulfill({status:503,json:{error:'Sketch unavailable'}});
  else if (url.pathname.startsWith('/api/sketches/')) { if (slow) await new Promise(r=>setTimeout(r,300)); body = {sketch:sketches.find(s=>s.id === url.pathname.split('/').at(-1))}; }
  else if (url.pathname === '/api/categories') body = {categories:[]};
  else if (url.pathname === '/api/sections') body = {sections:[]};
  else if (url.pathname === '/api/classes') body = {classes:[]};
  else if (url.pathname === '/api/library') body = {packs:[],textures:[{key:textureKey,category:'export-regression',format:'png',packId:'test',colorSpace:'srgb',tiling:true,variants:{png:`${base}/fixture-gray.png`}},{key:'export-regression/red.png',category:'export-regression',format:'hdr',packId:'test',colorSpace:'data',tiling:true,variants:{hdr:`${base}/fixture.hdr`}}]};
  else if (url.pathname === '/api/rooms') body = {rooms:[]};
  return route.fulfill({json:body});
});
const errors = [];
const page = await context.newPage();
page.on('pageerror', e=>errors.push(e.message));
async function unpack(bytes, name) {
  const files = new Map(); let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset+18), length = bytes.readUInt16LE(offset+26), extra = bytes.readUInt16LE(offset+28);
    assert.equal(bytes.readUInt16LE(offset+8),0);
    const filename = bytes.subarray(offset+30,offset+30+length).toString();
    const start = offset+30+length+extra, data = bytes.subarray(start,start+size);
    assert.equal(crc(data),bytes.readUInt32LE(offset+14),filename);
    assert(!files.has(filename),filename); assert(!filename.includes('..'));
    files.set(filename,data); offset = start+size;
  }
  assert.equal(bytes.readUInt32LE(offset),0x02014b50);
  const dir = join(output,name); await mkdir(dir,{recursive:true});
  for(const [file,data] of files){await mkdir(resolve(dir,file,'..'),{recursive:true});await writeFile(join(dir,file),data);}
  await writeFile(join(output,`${name}.zip`),bytes);
  return {files,dir};
}
async function bulk(buttonId, name, selectedShader) {
  slow = true;
  await page.locator(buttonId).click();
  const initiate = page.locator('#export-initiate');
  await initiate.waitFor();
  if (selectedShader) {
    const selectAll = page.getByRole('checkbox', {name:'Select all exports'});
    await page.waitForFunction(()=>document.querySelector('#export-select-all')?.checked);
    await selectAll.uncheck();
    assert(await initiate.isDisabled());
    await page.getByRole('checkbox', {name:`Select ${selectedShader}`,exact:true}).check();
    assert(await selectAll.evaluate(checkbox=>checkbox.indeterminate));
  }
  const download = page.waitForEvent('download');
  await initiate.click();
  assert.equal(await initiate.isDisabled(),true);
  const item = await download;
  slow = false;
  const path = join(output,`${name}-download.zip`);await item.saveAs(path);
  await page.waitForFunction(()=>!document.querySelector('#export-initiate').disabled);
  const status = await page.locator('#export-status').innerText();
  const errors = (await page.locator('.export-row-detail:visible').allTextContents()).join('\n');
  await page.locator('#export-close').click();
  return { ...(await unpack(await readFile(path),name)), status, errors };
}
function playerSettings(archive, folder) {
  return JSON.parse(archive.files.get(`${folder}/tweaks.json`).toString()).exportPlayer;
}
async function observeUniforms(page) {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    const useProgram = WebGL2RenderingContext.prototype.useProgram;
    const programs = new Set();
    HTMLCanvasElement.prototype.getContext = function(type, options) {
      const gl = getContext.call(this, type, options);
      if (type === 'webgl2') window.__exportGL = gl;
      return gl;
    };
    WebGL2RenderingContext.prototype.useProgram = function(program) {
      if (program && this === window.__exportGL) programs.add(program);
      useProgram.call(this, program);
    };
    window.__readExportUniform = name => {
      const gl = window.__exportGL;
      for (const program of programs) {
        const location = gl.getUniformLocation(program, name);
        if (!location) continue;
        const value = gl.getUniform(program, location);
        return ArrayBuffer.isView(value) ? [...value] : value;
      }
      throw new Error(`Exported sketch uniform not found: ${name}`);
    };
  });
}
async function render(file, expected) {
  const p = await context.newPage(), failures = [], requests=[];
  p.on('pageerror',e=>failures.push(e.message));
  p.on('request',r=>requests.push(r.url()));
  await p.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,options){const gl=original.call(this,type,type==='webgl2'?{...options,preserveDrawingBuffer:true}:options);if(type==='webgl2')window.__exportGL=gl;return gl;};
  });
  await p.route(/^https?:/,route=>new URL(route.request().url()).origin===exportedOrigin?route.continue():route.abort());
  await p.goto(exportedUrl(file));
  await p.waitForFunction(expected=>{const gl=window.__exportGL;if(!gl)return false;const pixel=new Uint8Array(4);gl.readPixels(gl.drawingBufferWidth/2,gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);return expected.every((value,i)=>Math.abs(pixel[i]-value)<=2);},expected);
  const result=await p.evaluate(()=>{const gl=window.__exportGL,pixel=new Uint8Array(4);gl.readPixels(gl.drawingBufferWidth/2,gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);return {pixel:[...pixel],error:gl.getError(),width:gl.drawingBufferWidth,height:gl.drawingBufferHeight};});
  assert.deepEqual(failures,[]);
  assert.equal(result.error,0);
  expected.forEach((v,i)=>assert(Math.abs(result.pixel[i]-v)<=2,JSON.stringify(result)));
  assert.equal(result.width/result.height,2);
  assert.equal(requests.filter(url=>/^https?:/.test(url)&&new URL(url).origin!==exportedOrigin).length,0);
  await p.screenshot({path:join(output,`${file.includes('URL')?'url':file.includes('export-b')?'shared-b':'library'}-offline.png`)});
  await p.close();return result;
}
try {
  await page.goto(`${base}/browse?list=my`);
  await page.locator('#library-export-all').waitFor();
  const archive=await bulk('#library-export-all','browse');
  assert.equal([...archive.files.keys()].filter(f=>f==='js/player.js').length,1);
  assert(archive.files.has('js/decoders.js'));
  assert(archive.files.has('js/render-session.js'));
  assert(!archive.files.has('js/demoplayer.js'));
  assert(archive.files.has('css/viewer.css'));
  assert.equal([...archive.files.keys()].filter(f=>f.startsWith('assets/')).length,1);
  const urlAsset = [...archive.files.keys()].find(f=>/^shaders\/URL-texture-export-url\/assets\/texture-[a-f0-9]+\.png$/.test(f));
  assert.deepEqual(archive.files.get(urlAsset),blue);
  const urlFolder = 'shaders/URL-texture-export-url';
  const exportedTweaks = JSON.parse(archive.files.get(`${urlFolder}/tweaks.json`).toString());
  const localTexture = `./assets/${urlAsset.split('/').at(-1)}`;
  assert.equal(exportedTweaks.baseline.sketch.Uniforms.u_tex, localTexture);
  assert.equal(exportedTweaks.variations.chosen.sketch.Uniforms.u_tex, localTexture);
  const metadata = JSON.parse(archive.files.get(`${urlFolder}/export-metadata.json`).toString());
  assert.deepEqual(metadata.originalURLs[urlAsset], [`${base}/fixture-url.png`]);
  assert.equal(metadata.tweakSources[`${urlFolder}/tweaks.json`]['/variations/chosen/sketch/Uniforms/u_tex'], `${base}/fixture-url.png`);
  const credits = archive.files.get(`${urlFolder}/credits.txt`).toString();
  assert(credits.includes(sketches[2].note));
  assert(!credits.includes('Other assets, license unknown.'));
  assert.deepEqual(archive.files.get(`${urlFolder}/thumbnail.jpg`), blue);
  assert.match(archive.files.get('js/player.js').toString(), /^\/\/ Auto-generated by the sketch exporter\./);
  assert.equal([...archive.files.keys()].filter(f=>f.startsWith('css/icons/') && f.endsWith('.svg')).length, 4);
  assert.equal(libraryFetches,1);
  assert.deepEqual(archive.files.get('assets/export-regression/gray.png'),gray);
  assert.equal([...archive.files.keys()].filter(file=>file.startsWith('assets/')&&file.endsWith('.js')).length,0);
  const config=playerSettings(archive,'shaders/Same-title-export-a');
  assert(![...archive.files.keys()].some(file=>file.endsWith('/player.json')));
  assert.deepEqual(config.saved.u_col,[64/255,128/255,1]);
  assert.equal(config.shader, undefined);
  assert.match(archive.files.get('shaders/Same-title-export-a/index.html').toString(), /<shader-player src="shader\.frag"><\/shader-player>/);
  assert.equal(archive.files.get('shaders/Same-title-export-a/includes/noise.frag').toString(), await readFile('src/shaderlibrary/includes/noise.frag', 'utf8'));
  assert.equal(archive.files.get('shaders/Same-title-export-a/includes/common.frag').toString(), await readFile('src/shaderlibrary/includes/common.frag', 'utf8'));
  assert(!archive.files.has('shaders/Same-title-export-a/includes/sdf3D.frag'));
  assert.match(archive.files.get('shaders/Same-title-export-a/shader.frag').toString(), /#include "noise.frag"/);
  const gallery=await context.newPage();await gallery.goto(pathToFileURL(join(archive.dir,'index.html')).href);
  assert.equal(await gallery.locator('a').count(),3);assert.equal(await gallery.locator('a strong').count(),3);
  await gallery.screenshot({path:join(output,'gallery.png')});await gallery.close();
  assert.equal([...archive.files.keys()].filter(f=>f.endsWith('/index.html')).length,3);
  const local=await render(join(archive.dir,'shaders/Same-title-export-a/index.html'),[28,28,191,255]);
  const controlsPage = await context.newPage();
  const playerFile = join(archive.dir, 'shaders/Same-title-export-a/index.html');
  await controlsPage.goto(exportedUrl(playerFile));
  const transport = controlsPage.locator('#timecontrols-panel');
  await transport.waitFor();
  await transport.waitFor({state:'hidden'});
  await controlsPage.mouse.move(16, 20);
  await transport.waitFor();
  await controlsPage.keyboard.press('Space');
  const play = transport.getByRole('button', {name:'Play playback'});
  await play.waitFor();
  assert.equal(await play.locator('span').getAttribute('data-icon'), 'symbol play');
  await transport.getByRole('button', {name:'Fullscreen', exact:true}).click();
  await controlsPage.waitForFunction(()=>document.fullscreenElement?.id === 'viewport-column');
  await transport.getByRole('button', {name:'Exit fullscreen'}).click();
  await controlsPage.waitForFunction(()=>!document.fullscreenElement);
  await transport.getByRole('button', {name:'Mute audio'}).hover();
  const volume = transport.getByRole('slider', {name:'Master volume'});
  await volume.waitFor();
  assert.equal(await volume.evaluate(input=>getComputedStyle(input.parentElement).overflow), 'clip');
  await volume.press('ArrowLeft');
  assert(Number(await volume.inputValue()) < 100);
  await controlsPage.close();
  const customPlayerFile = join(archive.dir, 'shaders/Same-title-export-a/hidden-controls.html');
  await writeFile(customPlayerFile, archive.files.get('shaders/Same-title-export-a/index.html').toString().replace('<shader-player ', '<shader-player show-controls="false" show-tweaks="false" '));
  const hiddenControlsPage = await context.newPage();
  await hiddenControlsPage.goto(exportedUrl(customPlayerFile));
  await hiddenControlsPage.locator('#canvas').waitFor();
  assert.equal(await hiddenControlsPage.locator('#timecontrols-panel').isVisible(), false);
  assert.equal(await hiddenControlsPage.locator('#viewer-panel').count(), 0);
  await hiddenControlsPage.close();
  const panelPage = await context.newPage();
  const panelErrors = [];
  panelPage.on('pageerror', error => panelErrors.push(error.message));
  await observeUniforms(panelPage);
  await panelPage.addInitScript(() => { Math.random = () => 0.75; });
  await panelPage.goto(exportedUrl(join(archive.dir, 'shaders/Same-title-export-a/index.html')));
  await panelPage.mouse.move(1, 1);
  await panelPage.getByRole('button', {name:'Restore tweaks', exact:true}).click();
  assert.equal(await panelPage.locator('#viewer-panel h2').count(),0);
  assert.equal(await panelPage.getByRole('button',{name:'Start playback',exact:true}).isVisible(),false);
  assert.equal(await panelPage.locator('#viewer-panel').getByRole('slider').count(), 7);
  assert.equal(await panelPage.getByRole('slider', {name:'u_tex', exact:true}).count(), 0);
  const readUniform = name => panelPage.evaluate(name => window.__readExportUniform(name), name);
  const changeSlider = async (name, value) => {
    await panelPage.getByRole('slider', {name, exact:true}).evaluate((input, value) => {
      input.value = String(value);
      input.dispatchEvent(new Event('input', {bubbles:true}));
    }, value);
    await panelPage.waitForTimeout(60);
  };
  await changeSlider('u_gain', 1);
  await changeSlider('u_offset.y', 0.25);
  await changeSlider('u_mode', 2);
  assert.equal(await readUniform('u_gain'), 1);
  assert.equal(await readUniform('u_mode'), 2);
  assert.deepEqual(await readUniform('u_offset'), [Math.fround(0.1), 0.25]);
  const changedPixel = await panelPage.evaluate(() => {
    const gl = window.__exportGL, pixel = new Uint8Array(4);
    gl.readPixels(gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel];
  });
  [55,14,128,255].forEach((value, index) => assert(Math.abs(changedPixel[index] - value) <= 2, JSON.stringify(changedPixel)));
  await panelPage.getByRole('button', {name:'Randomize'}).click();
  await panelPage.waitForTimeout(60);
  assert.equal(await readUniform('u_gain'), 0.75);
  assert.equal(await readUniform('u_mode'), 3);
  await panelPage.getByRole('button', {name:'Mutate'}).click();
  await panelPage.waitForTimeout(60);
  assert(Math.abs(await readUniform('u_gain') - 0.81) < 0.00001);
  assert.equal(await readUniform('u_mode'), 4);
  const stageWidth = () => panelPage.locator('#viewer-stage').evaluate(element => element.clientWidth);
  const dockedWidth = await stageWidth();
  await panelPage.getByRole('button', {name:'Float tweaks', exact:true}).click();
  assert(await stageWidth() > dockedWidth);
  await panelPage.getByRole('button', {name:'Minimize tweaks', exact:true}).click();
  assert.equal(await panelPage.locator('#viewer-panel').getByRole('slider').first().isVisible(), false);
  await panelPage.getByRole('button', {name:'Restore tweaks', exact:true}).click();
  await panelPage.getByRole('button', {name:'Dock tweaks', exact:true}).click();
  assert.equal(await stageWidth(), dockedWidth);
  await panelPage.getByRole('button', {name:'Minimize tweaks', exact:true}).click();
  assert(await stageWidth() > dockedWidth);
  await panelPage.getByRole('button', {name:'Restore tweaks', exact:true}).click();
  assert.equal(await stageWidth(), dockedWidth);
  await panelPage.setViewportSize({width:390,height:720});
  await panelPage.waitForTimeout(60);
  assert.equal(await panelPage.evaluate(() => window.__exportGL.drawingBufferWidth / window.__exportGL.drawingBufferHeight), 2);
  await panelPage.screenshot({path:join(output, 'viewer-panel-mobile.png')});
  await panelPage.setViewportSize({width:1100,height:720});
  await panelPage.screenshot({path:join(output, 'viewer-panel.png')});
  assert.deepEqual(panelErrors, []);
  await panelPage.close();
  console.log('standalone sliders update GPU float/int/vector uniforms and pixels; randomize, mutate, dock, float, minimize and responsive aspect passed');

  await render(join(archive.dir,'shaders/Same-title-export-b/index.html'),[28,28,191,255]);
  await render(join(archive.dir,'shaders/URL-texture-export-url/index.html'),[0,0,191,255]);
  const urlCard = page.locator('.library-card').filter({has:page.getByText('URL texture',{exact:true})});
  await urlCard.getByRole('button',{name:'Settings'}).click();
  const sketchSettings = page.locator('.sketch-settings-popup');
  const browseExport = sketchSettings.getByRole('button',{name:'Export Shader'});
  const [browseDownload] = await Promise.all([page.waitForEvent('download'), browseExport.click()]);
  const browseSingle = await unpack(await readFile(await browseDownload.path()),'browse-single');
  assert.equal(await page.locator('#export-popup').isVisible(), true);
  assert.equal(await page.locator('#export-initiate').isVisible(), false);
  assert.equal(await page.locator('.export-sketch-row').count(), 1);
  assert.match(browseSingle.files.get('index.html').toString(), /<shader-player src="shaders\/URL-texture-export-url\/shader\.frag">/);
  assert(browseSingle.files.has('shaders/URL-texture-export-url/index.html'));
  assert(!browseSingle.files.has('shaders/Same-title-export-a/index.html'));
  await page.locator('#export-close').click();
  failSketchId = 'export-url';
  await browseExport.click();
  const failure = page.locator('#export-popup');
  await failure.waitFor();
  assert.match(await failure.locator('.export-row-detail:visible').innerText(), /Sketch unavailable/);
  await failure.locator('#export-close').click();
  failSketchId = "";
  await sketchSettings.getByRole('button',{name:'CLOSE',exact:true}).click();
  console.log('Bundled URL texture renders with external requests blocked');
  console.log('browse ZIP, CRCs, original texture paths and bytes, shared assets, duplicate titles, local rendering, sRGB, saved float/int/vector values, aspect and URL textures passed',local);
  await page.locator('#header-signin').click();
  await page.locator('#user-popup[open]').waitFor();
  const userArchive=await bulk('#user-export-all','user');
  assert.equal([...userArchive.files.keys()].filter(f=>f.startsWith('assets/')).length,1);
  assert.deepEqual(userArchive.files.get(urlAsset),blue);
  await render(join(userArchive.dir,'shaders/Same-title-export-a/index.html'),[28,28,191,255]);
  assert.match(userArchive.status,/ZIP file ready/);
  assert.equal(await page.locator('#user-export-all .icon-label').count(), 1);
  console.log('user popup export passed');
  await page.locator('#user-close').click();
  const selectedArchive = await bulk('#library-export-all','selected','URL texture');
  assert.deepEqual(selectedArchive.files.get('js/player.js'), archive.files.get('js/player.js'));
  assert.match(selectedArchive.status,/Exported 1 of 1 shaders/);
  assert(selectedArchive.files.has('shaders/URL-texture-export-url/index.html'));
  assert(!selectedArchive.files.has('shaders/Same-title-export-a/index.html'));
  slow = true;
  let canceledDownload = false;
  const onCanceledDownload = () => { canceledDownload = true; };
  page.on('download', onCanceledDownload);
  await page.locator('#library-export-all').click();
  await page.locator('#export-initiate').click();
  const confirmation = page.waitForEvent('dialog').then(async dialog => {
    assert.match(dialog.message(), /will cancel the export/);
    await dialog.accept();
  });
  await Promise.all([confirmation, page.locator('#export-close').click()]);
  await page.locator('#export-popup').waitFor({state:'hidden'});
  await page.waitForFunction(()=>!document.querySelector('#export-initiate').disabled);
  page.off('download', onCanceledDownload);
  assert.equal(canceledDownload, false);
  slow = false;
  failTexture = true;
  const inline = structuredClone(sketches[2].tweaks);
  inline.baseline.sketch.Uniforms.u_tex = inline.variations.chosen.sketch.Uniforms.u_tex = `data:image/png;base64,${blue.toString('base64')}`;
  sketches.push(make('inline', 'Inline image', shader, inline));
  const partial = await bulk('#library-export-all','partial');
  assert.match(partial.errors,/Unable to export texture/);
  assert.match(partial.status,/Exported 2 of 4 shaders/);
  assert(!partial.files.has('shaders/Same-title-export-a/index.html'));
  assert(!partial.files.has('shaders/Same-title-export-b/index.html'));
  assert(partial.files.has('shaders/URL-texture-export-url/index.html'));
  assert.equal(JSON.parse(partial.files.get('shaders/Inline-image-inline/tweaks.json')).baseline.sketch.Uniforms.u_tex, localTexture);
  await render(join(partial.dir,'shaders/Inline-image-inline/index.html'),[0,0,191,255]);
  sketches.pop();
  failTexture = false;
  console.log('texture download failure feedback and recovery passed');
  sketches[0].shader = sketches[0].shader.replace('uniform int u_mode', 'uniform float u_mode');
  await page.goto(`${base}/sketch/export-a?gl-debug`);
  await page.waitForFunction(()=>window.__hatchi?.canvas.isShaderReady, null, {timeout:30000});
  await page.waitForTimeout(1200);
  const online = await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{const c=window.__hatchi.canvas,gl=c.webglContext,p=new Uint8Array(4);gl.readPixels(gl.drawingBufferWidth/2,gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);resolve({pixel:[...p],error:gl.getError()});})));
  assert.equal(online.error,0);
  await page.screenshot({path:join(output,'online-reference.png')});
  console.log('online rendering',online);
  await page.locator('#code-more').click();
  const singleDownload=page.waitForEvent('download');
  await page.locator('#code-export').click();
  const single=await singleDownload;const singlePath=join(output,'single-download.zip');await single.saveAs(singlePath);
  assert.equal(await page.locator('#export-popup').isVisible(), true);
  assert.equal(await page.locator('#export-initiate').isVisible(), false);
  const singleArchive=await unpack(await readFile(singlePath),'single');
  assert.match(singleArchive.files.get('index.html').toString(), /<shader-player src="shaders\/Same-title-export-a\/shader\.frag">/);
  assert(singleArchive.files.has('shaders/Same-title-export-a/index.html'));
  const singleRender=await render(join(singleArchive.dir,'index.html'),[28,28,191,255]);
  assert.deepEqual(singleRender.pixel,online.pixel);
  console.log('editor single export and online/exported pixel equivalence passed');
  const hdrTweaks=structuredClone(tweaks);hdrTweaks.variations.chosen.sketch.Uniforms.u_tex='export-regression/red.png';
  const inputShader=`void main(){float inputState=u_time+u_resolution.x+u_aspect+u_pixelScale+u_mouse.x+u_mouseButton+u_drag.x+u_scroll.y+u_zoom_towards_mouse.z+u_keyboard[KEY_A].pressed+u_mouseButtons[MOUSE_LEFT].pressed;fragColor=vec4(fract(inputState),0.0,0.0,1.0);}`;
  sketches.splice(0,sketches.length,make('export-hdr','HDR',shader,hdrTweaks),make('export-input','Input',inputShader,{baseline:{aspect:2}}));
  await page.goto(`${base}/browse?list=my`);
  const extra=await bulk('#library-export-all','extra');
  assert.deepEqual(extra.files.get('assets/export-regression/red.hdr'),hdr);
  assert(!extra.files.has('assets/export-regression/red.png'));
  await render(join(extra.dir,'shaders/HDR-export-hdr/index.html'),[128,0,191,255]);
  console.log('HDR texture packaged and rendered offline with half float data passed');
  const inputPage=await context.newPage();const inputErrors=[];inputPage.on('pageerror',e=>inputErrors.push(e.message));
  await observeUniforms(inputPage);
  await inputPage.route(/^https?:/,route=>new URL(route.request().url()).origin===exportedOrigin?route.continue():route.abort());
  await inputPage.goto(exportedUrl(join(extra.dir,'shaders/Input-export-input/index.html')));
  await inputPage.waitForFunction(() => {
    try { return window.__readExportUniform('u_time') > 0; }
    catch { return false; }
  });
  const uniform = name => inputPage.evaluate(name => window.__readExportUniform(name), name);
  assert(await uniform('u_time')>0);
  assert.equal(await uniform('u_aspect'),2);assert.equal(await uniform('u_pixelScale'),1);
  assert.deepEqual(Object.values(await uniform('u_resolution')),[640,320]);
  await inputPage.keyboard.down('a');await inputPage.waitForTimeout(80);assert.equal(await uniform('u_keyboard[0].pressed'),1);
  await inputPage.keyboard.up('a');await inputPage.waitForTimeout(80);assert.equal(await uniform('u_keyboard[0].pressed'),0);
  await inputPage.mouse.move(200,180);await inputPage.mouse.down();await inputPage.mouse.move(230,180);await inputPage.waitForTimeout(80);
  assert.equal(await uniform('u_mouseButton'),1);assert.equal(await uniform('u_mouseButtons[0].pressed'),1);
  assert((await uniform('u_drag'))[0]>0);assert((await uniform('u_mouse'))[0]>0);
  await inputPage.mouse.up();await inputPage.mouse.wheel(0,100);await inputPage.waitForTimeout(120);
  assert((await uniform('u_scroll'))[1]<0);assert((await uniform('u_zoom_towards_mouse'))[2]>1);
  assert.deepEqual(inputErrors,[]);assert.equal(await inputPage.evaluate(()=>window.__exportGL.getError()),0);await inputPage.close();
  console.log('exported time, resolution, aspect, pixel scale, keyboard, mouse, drag, scroll and zoom uniforms passed');
  sketches.splice(0,sketches.length,make('unsupported','Unsupported',shader,{baseline:{twoPass:true,frameFeedback:true}}),make('supported','Supported',shader,tweaks));
  await page.goto(`${base}/browse?list=my`);
  const warned=await bulk('#library-export-all','warnings');
  assert(warned.files.has('shaders/Unsupported-unsupported/index.html'));
  assert(warned.files.has('shaders/Supported-supported/index.html'));
  assert.match(warned.files.get('export-warnings.txt').toString(),/Unsupported:.*may look different/);
  assert.match(warned.status,/ZIP file ready/);
  assert.match(warned.errors,/Unsupported:/);
  await render(join(warned.dir,'shaders/Supported-supported/index.html'),[28,28,191,255]);
  await page.locator('#header-signin').click();
  const userWarned=await bulk('#user-export-all','user-warnings');
  assert(userWarned.files.has('shaders/Unsupported-unsupported/index.html'));
  assert.match(userWarned.status,/ZIP file ready/);
  assert.match(userWarned.errors,/Unsupported:/);
  await page.locator('#user-close').click();
  console.log('unsupported features report warnings while both bulk exports include every sketch');
  await verifyExportMedia({ context, page, base, sketches, make, bulk, exportedUrl, output });
  const audioBytes = amplitude => {
    const rate=8000,bytes=Buffer.alloc(44+rate*2);
    bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(rate*2,40);
    for(let i=0;i<rate;i++)bytes.writeInt16LE(Math.round(amplitude*Math.sin(i*2*Math.PI*440/rate)),44+i*2);
    return bytes;
  };
  const audioShader='uniform sampler2D u_audio_music; uniform sampler2D u_tex; void main(){AudioHelper a=read_audio_data(u_audio_music);fragColor=vec4(a.duration,u_duration/24.0,texture(u_tex,vUV).b,1.0);}';
  const externalAudio = 'https://export-media.example/fixture.wav';
  await context.route(externalAudio, route => route.fulfill({contentType:'audio/wav',body:audioBytes(20000),headers:{'Access-Control-Allow-Origin':'*'}}));
  const audioSketch = (id,source) => make(id,id,audioShader,{baseline:{aspect:2,duration:12,sketch:{Uniforms:{u_tex:textureKey,u_audio_music:{source,bpm:90,bpm_samples_delay:2000,loop:false}}}},variations:{}});
  sketches.splice(0,sketches.length,audioSketch('audio-a',`data:audio/wav;base64,${audioBytes(4000).toString('base64')}`),audioSketch('audio-b',externalAudio));
  await page.goto(`${base}/browse?list=my`);
  const audioArchive=await bulk('#library-export-all','audio-gallery');
  const audioAssets=[...audioArchive.files.keys()].filter(file=>/^shaders\/[^/]+\/assets\/audio-/.test(file));
  assert.equal(audioAssets.length,2);
  assert(audioAssets.some(file=>audioArchive.files.get(file).equals(audioBytes(4000))));assert(audioAssets.some(file=>audioArchive.files.get(file).equals(audioBytes(20000))));
  for(const id of ['audio-a','audio-b']){
    const config=playerSettings(audioArchive,`shaders/${id}-${id}`);
    assert.equal(config.textures.u_audio_music.audio.bpm,90);assert.equal(config.textures.u_audio_music.audio.bpm_samples_delay,2000);assert.equal(config.textures.u_audio_music.audio.loop,false);
    await render(join(audioArchive.dir,`shaders/${id}-${id}/index.html`),[255,128,55,255]);
  }
  console.log('gallery audio exports preserve settings, package distinct same-uniform files without collisions and render AudioHelper with textures offline');
  const demoSketch = make('demo-shader', 'Demo shader', 'void main(){fragColor=vec4(1.,0.,0.,1.);}', {baseline:{}});
  sketches.splice(0, sketches.length, demoSketch);
  const items = [{id:'one',sketchId:demoSketch.id,duration:20},{id:'missing',sketchId:'unavailable',duration:2}];
  const soundtrack = {source:`data:audio/wav;base64,${audioBytes(4000).toString('base64')}`,volume:0.4,bpm:120,bpm_samples_delay:0,sourceOffset:0.45,loop:true};
  const missingAudio = 'https://export-media.example/missing.ogg';
  await context.route(missingAudio, route => route.fulfill({status:404,headers:{'access-control-allow-origin':'*'}}));
  await context.route(`${base}/api/audio-source?url=${encodeURIComponent(missingAudio)}`, route => route.fulfill({status:502}));
  demos.push({...make('demo-export','Demo export'),className:'',sectionId:null,sectionName:null,note:'Demo notes',defaultDuration:4,audio:{...soundtrack,source:missingAudio},extraAudio:[soundtrack],items});
  await page.goto(`${base}/browse?list=my`);
  const demoArchive = await bulk('#library-export-all','demo-gallery');
  const demoFolder = 'demos/Demo-export-demo-export';
  assert.match(demoArchive.status,/2 errors/);
  assert.match(demoArchive.errors,/unavailable/);
  assert(demoArchive.files.has('js/demoplayer.js'));
  assert(demoArchive.files.has(`${demoFolder}/shaders/Demo-shader-demo-shader/index.html`));
  assert(demoArchive.files.has('shaders/Demo-shader-demo-shader/index.html'));
  const manifest = JSON.parse(demoArchive.files.get(`${demoFolder}/demo.json`));
  assert.deepEqual(manifest.demo.items,items);
  assert.equal(manifest.demo.audio.source,'');
  assert.equal(manifest.sketches.unavailable,null);
  assert.deepEqual(manifest.missingFiles.map(file=>file.source),[missingAudio,'unavailable']);
  assert.match(demoArchive.files.get(`${demoFolder}/credits.txt`).toString(),/Demo notes[\s\S]*Demo shader by Export Test/);
  assert.match(demoArchive.files.get('index.html').toString(),/<h2>Demos<\/h2>[\s\S]*<h2>Sketches<\/h2>/);
  const demoPage = await context.newPage();
  const missingRequests = [];
  let soundtrackRequested = false;
  demoPage.on('request',request=>{
    const path = new URL(request.url()).pathname;
    if (/missing[.-]|^\/api\/sketches\//.test(path)) missingRequests.push(request.url());
    if (path.includes('/assets/audio-')) soundtrackRequested = true;
  });
  const soundtrackFallback = demoPage.waitForResponse(response=>response.url().includes('/assets/audio-') && response.request().headers().range === 'bytes=0-0');
  await demoPage.route(/^https?:/,route=>new URL(route.request().url()).origin===exportedOrigin?route.continue():route.abort());
  await demoPage.goto(exportedUrl(join(demoArchive.dir,demoFolder,'index.html')));
  const missingFiles = demoPage.getByRole('dialog',{name:'This demo contains missing files'});
  await missingFiles.getByText(missingAudio,{exact:false}).waitFor();
  await missingFiles.getByText('unavailable',{exact:false}).waitFor();
  assert.equal(soundtrackRequested,false);
  await missingFiles.getByRole('button',{name:'Close'}).click();
  await missingFiles.waitFor({state:'hidden'});
  await demoPage.locator('#canvas').waitFor();
  assert.equal(Number(await demoPage.locator('#timecontrols-seek').inputValue()),0);
  if (await demoPage.getByText('Click to start demo',{exact:true}).isVisible()) await demoPage.mouse.click(25,25);
  assert.equal((await soundtrackFallback).status(), 200);
  await demoPage.waitForFunction(()=>document.body.classList.contains('kiosk') && document.querySelector('#timecontrols-time')?.textContent.endsWith('0:22'));
  await demoPage.waitForFunction(()=>Number(document.querySelector('#timecontrols-seek')?.value)>0.15);
  await demoPage.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await demoPage.waitForTimeout(500);
  assert.deepEqual(missingRequests,[]);
  assert.equal(await demoPage.getByRole('button',{name:'Error (click for details)'}).count(),0);
  console.log('Missing demo files list their original references and playback continues with the bundled tracks.');
  await demoPage.close();
  const brokenDemo = await context.newPage();
  await brokenDemo.route('**/Demo-shader-demo-shader/shader.frag', route => route.fulfill({status:404}));
  await brokenDemo.goto(exportedUrl(join(demoArchive.dir,demoFolder,'index.html')));
  await brokenDemo.getByRole('dialog',{name:'This demo contains missing files'}).getByRole('button',{name:'Close'}).click();
  await brokenDemo.getByRole('button',{name:'Error (click for details)'}).first().click();
  await brokenDemo.getByRole('dialog',{name:'Error'}).getByText(/Unable to load .*shader\.frag \(404\)/).waitFor();
  await brokenDemo.close();
  if (server) {
    const sized = structuredClone(streamSketch);
    Object.assign(sized, { id: 'size-estimate', title: 'Size estimate', thumbnailUrl: '' });
    sized.tweaks.baseline.sketch.Uniforms.u_tex = `${base}/fixture-sized.png`;
    sized.tweaks.variations.chosen.sketch.Uniforms.u_tex = `${base}/fixture-sized.png`;
    sketches.splice(0, sketches.length, streamSketch, sized);
    demos.length = 0;
    await page.goto(`${base}/browse`);
    await page.locator('#library-export-all').click();
    const estimate = page.locator('#export-size');
    const estimatedMb = async () => Number((await estimate.innerText()).replace(/^Size: ~/,'').replace(/mb$/,'').replaceAll(',',''));
    const largeRow = page.getByRole('checkbox', { name: 'Select Size estimate', exact: true });
    await page.getByText(/^Size: ~[\d.,]+mb$/).waitFor();
    const both = await estimatedMb();
    assert(both >= 80 && both < 100);
    await largeRow.uncheck();
    await page.getByText(/^Size: ~[\d.,]+mb$/).waitFor();
    const small = await estimatedMb();
    assert(small > 0 && small < 20);
    assert(Math.abs(both - small - 80) < 1);
    await page.getByRole('checkbox', { name: 'Select URL texture', exact: true }).uncheck();
    await estimate.waitFor({ state: 'hidden' });
    await page.locator('#export-close').click();
    sketches.pop();
    console.log('ZIP size estimate uses media headers, updates when the selection changes, and hides for an empty selection.');
    const openExport = async title => {
      await page.locator('#library-export-all').click();
      const all = page.getByRole('checkbox', {name:'Select all exports'});
      await all.uncheck();
      await page.getByRole('checkbox', {name:`Select ${title}`,exact:true}).check();
      await page.locator('#export-initiate').click();
    };
    const saveToTestFile = () => page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
      });
    });
    await saveToTestFile();
    await openExport('URL texture');
    await page.getByText(/ZIP file ready/).waitFor();
    const diskBytes = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (await root.getFileHandle('my-shaders.zip')).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    });
    const streamed = await unpack(Buffer.from(diskBytes), 'streamed');
    const streamedTexture = [...streamed.files].find(([path]) => path.startsWith('shaders/URL-texture-export-url/assets/'));
    assert.deepEqual(streamedTexture?.[1], blue);
    await page.locator('#export-close').click();

    const large = structuredClone(streamSketch);
    Object.assign(large, { id: 'large-export', title: 'Large export', thumbnailUrl: '' });
    large.tweaks.baseline.sketch.Uniforms.u_tex = `${base}/fixture-large.png`;
    large.tweaks.variations.chosen.sketch.Uniforms.u_tex = `${base}/fixture-large.png`;
    sketches.push(large);
    const acceptLargeMedia = dialog => dialog.accept();
    page.on('dialog', acceptLargeMedia);
    await openExport('Large export');
    await page.getByText(/ZIP file ready/).waitFor({ timeout: 60_000 });
    const diskSize = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      return (await (await root.getFileHandle('my-shaders.zip')).getFile()).size;
    });
    assert(diskSize > 257 * 1024 * 1024);
    await page.locator('#export-close').click();
    await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
    await openExport('Large export');
    await page.getByText(/exceeds the browser download limit/).waitFor({ timeout: 60_000 });
    assert(await page.getByRole('checkbox', {name:'Select Large export',exact:true}).isChecked());
    assert(await page.locator('#export-initiate').isEnabled());
    await page.locator('#export-close').click();
    page.off('dialog', acceptLargeMedia);
    console.log('Disk ZIP passed CRC checks and streamed a 257 MiB chunked asset; fallback stopped at its limit and kept the selection.');
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); server?.close();exportedServer.close(); }
