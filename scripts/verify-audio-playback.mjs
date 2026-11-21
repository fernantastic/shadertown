import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
const base = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['127.0.0.1','localhost'].includes(new URL(base).hostname));
const output=resolve('playwright/audio-playback');await mkdir(output,{recursive:true});
const rate=16000,frames=rate*4,wav=Buffer.alloc(44+frames*2);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(frames*2,40);
for(let i=0;i<frames;i++)wav.writeInt16LE(Math.round((i<rate*2?4000:20000)*Math.sin(i*2*Math.PI*(i<rate*2?100:6000)/rate)),44+i*2);
const server=createServer(async(req,res)=>{try{const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(pathname==='/tone.wav'){res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Content-Type','audio/wav');res.end(wav);return}const file=resolve(output,`.${pathname}`);assert(file.startsWith(output+sep));res.setHeader('Content-Type',({html:'text/html',js:'text/javascript',css:'text/css',bin:'audio/wav'})[file.split('.').at(-1)]??'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end()}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({args:['--autoplay-policy=no-user-gesture-required','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
const context=await browser.newContext({storageState:'playwright/.auth/audio-local-state.json',acceptDownloads:true,viewport:{width:1300,height:850}});
await context.grantPermissions(['microphone']);
const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
const shader='uniform sampler2D u_audio_music; void main(){AudioHelper a=read_audio_data(u_audio_music);float useData=a.volume+a.volumeSmooth+a.peak+a.bass+a.mids+a.treble+a.brightness+a.isActive+a.bpm+a.beat+a.beatPhase+a.beatPulse+a.duration+a.currentTime+audio_spectrum(u_audio_music,0.2)+audio_waveform(u_audio_music,0.2);fragColor=vec4(1.0,u_duration/12.0,step(99999.0,useData),1.0);}';
let id;
const seek=async(p,t)=>{await p.locator('#timecontrols-seek').evaluate((e,t)=>{e.value=String(t);e.dispatchEvent(new Event('input',{bubbles:true}));},t);await p.waitForFunction(()=>{const s=window.__hatchi?.canvas.audioTextures.get('u_audio_music')??window.testAudio?.get('u_audio_music')?.source;if(!s?.key)return true;const duration=s.reader?.duration||s.reader?.duration;if(!duration)return false;if(!s.settings.loop&&s.time>=duration)return true;return s.windowTime===s.position()&&!s.analysisLoad});};
const inject=()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,options){const gl=original.call(this,type,type==='webgl2'?{...options,preserveDrawingBuffer:true}:options);if(type==='webgl2')window.testGL=gl;return gl};};
const data=p=>p.evaluate(()=>{const c=window.__hatchi?.canvas;const s=c?.audioTextures.get('u_audio_music')??window.testAudio?.get('u_audio_music')?.source;return s?{pixels:[...s.update()],gain:s.outputGain?.gain.value,settings:s.settings,media:{time:s.media?.currentTime,paused:s.media?.paused},time:c?.time}:null});
const pixel=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>{const gl=window.__hatchi?.canvas.webglContext??window.testGL;const p=new Uint8Array(4);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.readPixels(gl.drawingBufferWidth/2,gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);r([...p])})));
async function startPlayback(p,label){
 const start=p.getByRole('button',{name:'Start playback',exact:true});await start.waitFor();assert.equal(await p.locator('#timecontrols-play').getAttribute('aria-label'),'Play playback');await p.waitForTimeout(200);assert.equal(Number(await p.locator('#timecontrols-seek').inputValue()),0);
 const button=await start.boundingBox(),canvas=await p.locator('#canvas').boundingBox();assert(Math.abs(button.x+button.width/2-canvas.x-canvas.width/2)<2);assert(Math.abs(button.y+button.height/2-canvas.y-canvas.height/2)<2);
 await start.click();await p.waitForTimeout(150);assert.equal(await start.isVisible(),false);assert(Number(await p.locator('#timecontrols-seek').inputValue())>0);console.log(label,'starts paused with centered play button');
}
async function transport(p,label){
 assert.equal(await p.locator('#timecontrols-seek').getAttribute('max'),'12');
 await seek(p,1);assert.equal(await p.locator('#timecontrols-play').getAttribute('aria-label'),'Play playback');
 await p.waitForTimeout(150);assert.equal(Number(await p.locator('#timecontrols-seek').inputValue()),1);
 const fadeAudio=await data(p);if(fadeAudio?.gain!==undefined)assert(Math.abs(fadeAudio.gain-.5)<.03,`${label} audio fade gain ${fadeAudio.gain}`);
 let px=await pixel(p);assert(Math.abs(px[0]-128)<4,`${label} fade in ${px}`);
 await seek(p,6);px=await pixel(p);assert(px[0]>250&&px[1]>250,`${label} full brightness ${px}`);
 await seek(p,11);px=await pixel(p);assert(Math.abs(px[0]-64)<4,`${label} fade out ${px}`);
 await seek(p,12);await p.waitForTimeout(180);assert.equal(Number(await p.locator('#timecontrols-seek').inputValue()),12);assert((await pixel(p))[0]<3);
 await p.locator('#timecontrols-restart').click();assert.equal(Number(await p.locator('#timecontrols-seek').inputValue()),0);
 await p.locator('#timecontrols-seek').focus();await p.keyboard.press('Space');await p.waitForTimeout(150);assert.equal(await p.locator('#timecontrols-play').getAttribute('aria-label'),'Pause playback');
 await p.keyboard.press('Space');assert.equal(await p.locator('#timecontrols-play').getAttribute('aria-label'),'Play playback');
 await p.locator('#timecontrols-play').click();const bar=await p.locator('#timecontrols-seek').boundingBox();await p.mouse.click(bar.x+bar.width*.75,bar.y+bar.height/2);assert.equal(await p.locator('#timecontrols-play').getAttribute('aria-label'),'Pause playback');assert(Math.abs(Number(await p.locator('#timecontrols-seek').inputValue())-9)<.6,`${label} pointer seek ${await p.locator('#timecontrols-seek').inputValue()} bbox ${JSON.stringify(bar)}`);
 await p.locator('#timecontrols-mute').click();assert.equal(await p.locator('#timecontrols-mute').getAttribute('aria-pressed'),'true');await p.locator('#timecontrols-mute').click();
 await p.locator('#timecontrols-fullscreen').click();await p.waitForFunction(()=>document.fullscreenElement?.id==='canvas');await p.evaluate(()=>document.exitFullscreen());await p.waitForFunction(()=>!document.fullscreenElement);
 console.log(label,'transport, duration uniform, fade pixels, endpoint, restart, Space, mute and fullscreen passed');
}
async function analysis(p,label){
 await seek(p,1);await p.waitForFunction(()=>{const s=window.__hatchi?.canvas.audioTextures.get('u_audio_music')??window.testAudio?.get('u_audio_music')?.source;return s?.update()[10]===1&&s.audioWindow});
 const low=await data(p);assert(Math.abs(low.pixels[17]-4)<.01);assert(Math.abs(low.pixels[18]-1)<.01);assert(low.pixels[1]>.07&&low.pixels[1]<.11);
 await p.waitForTimeout(180);assert.deepEqual((await data(p)).pixels,low.pixels);
 await seek(p,3);const high=await data(p);assert(high.pixels[1]>low.pixels[1]*4,`High/low RMS ${high.pixels[1]} / ${low.pixels[1]}`);assert(high.pixels[9]>low.pixels[9]*10);assert(high.pixels[7]>low.pixels[7]);
 await p.locator('#timecontrols-mute').click();await p.waitForTimeout(180);assert.deepEqual((await data(p)).pixels,high.pixels);assert((await data(p)).gain<.001);await p.locator('#timecontrols-mute').click();
 await seek(p,5);const loop=await data(p);assert(Math.abs(loop.pixels[18]-1)<.01);assert(Math.abs(loop.pixels[1]-low.pixels[1])<.001);
 console.log(label,'paused FFT/waveform, stable snapshots, frequency bands, file duration/time, looping and mute-independent analysis passed');
}
try{
 const response=await context.request.post(`${base}/api/sketches`,{data:{title:'Disposable audio playback regression',shader,tweaks:{baseline:{sketch:{Uniforms:{u_audio_music:{source:process.env.EMBED_AUDIO ? `data:audio/wav;base64,${wav.toString("base64")}` : `${origin}/tone.wav`,bpm:120,bpm_samples_delay:0,loop:true}}}},variations:{}},isDraft:false}});assert(response.ok(),await response.text());id=(await response.json()).sketch.id;
 await page.addInitScript(inject);await page.goto(`${base}/sketch/${id}?gl-debug`);await page.waitForFunction(()=>window.__hatchi?.canvas.isShaderReady);
 await page.locator('#code-sketch').click();assert.equal(await page.locator('#code-sketch-duration').inputValue(),'120');assert(!await page.locator('#code-sketch-fade-enabled').isChecked());assert(!await page.locator('#code-sketch-fade-in-row').isVisible());
 await page.locator('#code-sketch-duration').fill('12');await page.locator('#code-sketch-duration').dispatchEvent('change');await page.locator('#code-sketch-fade-enabled').check();
 assert.equal(await page.locator('#code-sketch-fade-in').inputValue(),'3');assert.equal(await page.locator('#code-sketch-fade-out').inputValue(),'5');
 await page.locator('#code-sketch-fade-in').fill('2');await page.locator('#code-sketch-fade-in').dispatchEvent('change');await page.locator('#code-sketch-fade-out').fill('4');await page.locator('#code-sketch-fade-out').dispatchEvent('change');
 const saved=page.waitForResponse(r=>r.url().endsWith(`/api/sketches/${id}/revisions`)&&r.request().method()==='POST');await page.locator('#code-save-sketch').click();const saveResponse=await saved;assert(saveResponse.ok(),await saveResponse.text());await page.waitForFunction(()=>document.querySelector('#code-save-sketch').disabled);await page.reload();await page.waitForFunction(()=>window.__hatchi?.canvas.isShaderReady);await page.locator('#code-sketch').click();assert.equal(await page.locator('#code-sketch-duration').inputValue(),'12');assert(await page.locator('#code-sketch-fade-enabled').isChecked());await page.locator('#code-sketch').click();
 await startPlayback(page,'Live app');await transport(page,'Live app');await analysis(page,'Live app');await page.screenshot({path:join(output,'live.png')});
 await page.evaluate(() => { Object.defineProperty(window, "showSaveFilePicker", { value: undefined }); });
 await page.locator('#code-more').click();const download=page.waitForEvent('download');await page.locator('#code-export').click();const file=await download;await file.saveAs(join(output,'sketch.zip'));const bytes=await readFile(join(output,'sketch.zip'));let at=0;
 while(bytes.readUInt32LE(at)===0x04034b50){const size=bytes.readUInt32LE(at+18),n=bytes.readUInt16LE(at+26),extra=bytes.readUInt16LE(at+28),name=bytes.subarray(at+30,at+30+n).toString(),start=at+30+n+extra;assert(!name.includes('..'));await mkdir(resolve(output,name,'..'),{recursive:true});await writeFile(join(output,name),bytes.subarray(start,start+size));at=start+size}
 const exported=await context.newPage();const requests=[];exported.on('request',r=>requests.push(r.url()));exported.on('pageerror',e=>errors.push(e.message));await exported.addInitScript(inject);

 await exported.addInitScript(()=>{const NativeMap=window.Map;window.Map=class extends NativeMap{set(k,v){if(k==='u_audio_music'&&v?.source&&v?.texture)window.testAudio=this;return super.set(k,v)}}});
 await exported.goto(`${origin}/index.html`);await exported.waitForFunction(()=>window.testAudio?.size===1);await startPlayback(exported,'Exported player');await transport(exported,'Exported player');await analysis(exported,'Exported player');assert(!requests.some(url=>new URL(url).pathname.startsWith('/api/')));if(process.env.EMBED_AUDIO)assert(!requests.some(url=>url.endsWith('/tone.wav')));
 assert.equal(await exported.locator('#viewer-panel').count(),0);assert.equal(await exported.locator('dialog').count(),0);assert.equal(await exported.getByRole('button',{name:'Source',exact:true}).count(),0);assert.equal(await exported.getByRole('button',{name:'Audio settings',exact:true}).count(),0);
 await exported.screenshot({path:join(output,'exported.png')});assert.deepEqual(errors,[]);console.log('Exported player hides audio source/settings and title; no browser errors');
}finally{if(id){const cleanup=await context.request.delete(`${base}/api/sketches/${id}`);assert(cleanup.ok(),'Fixture cleanup failed')}await browser.close();server.close()}

