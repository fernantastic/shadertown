import assert from 'node:assert/strict';
import { webkit, firefox, chromium, devices } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const base = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const output = resolve('playwright/audio-playback/live-transport'); await mkdir(output, { recursive: true });
const setupBrowser = await chromium.launch(); const setup = await setupBrowser.newContext({ storageState: 'playwright/.auth/audio-local-state.json' });
const urls = ['https://upload.wikimedia.org/wikipedia/commons/f/f5/Arpeggio_Dreamer.ogg', 'https://upload.wikimedia.org/wikipedia/commons/8/88/Kevin_MacLeod_-_Limit_70.ogg'];
const response = await setup.request.post(`${base}/api/sketches`, { data: { title: 'Disposable cross-browser audio', shader: 'uniform sampler2D u_audio_a; uniform sampler2D u_audio_b; uniform sampler2D u_audio_c; void main(){AudioHelper a=read_audio_data(u_audio_a); AudioHelper b=read_audio_data(u_audio_b);AudioHelper c=read_audio_data(u_audio_c);fragColor=vec4(a.volume+b.volume+c.volume,fract(u_time),a.currentTime/360.0,1.0);}', tweaks: { baseline: { duration: 360, sketch: { Uniforms: Object.fromEntries(['a','b','c'].map((k, i) => [`u_audio_${k}`, { source: urls[i % 2], volume: 0.1, loop: true }])) } }, variations: {} }, isDraft: false } }); assert(response.ok(), await response.text()); const id = (await response.json()).sketch.id;
const results = [];
try {
 for (const [type, name, options] of [[webkit, 'webkit-iphone', devices['iPhone 13']], [firefox, 'firefox-desktop', {viewport:{width:1280,height:800}}]]) {
  let browser, context, page; const errors = [];
  try {
   browser = await type.launch(); context = await browser.newContext({ storageState: 'playwright/.auth/audio-local-state.json', ...options }); await context.route('https://upload.wikimedia.org/**', async route => {
    const file = route.request().url().includes('Arpeggio') ? 'arpeggio.ogg' : 'limit70.ogg';
    const bytes = await readFile(resolve('playwright/audio-playback/bounded-transport', file));
    const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/), first = range ? Number(range[1]) : 0, last = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    await route.fulfill({ status: range ? 206 : 200, contentType: 'audio/ogg', body: bytes.subarray(first, last + 1), headers: { 'access-control-allow-origin':'*', 'access-control-expose-headers':'Content-Range,Content-Length,Accept-Ranges', 'accept-ranges':'bytes', ...(range ? {'content-range':`bytes ${first}-${last}/${bytes.length}`} : {}) } });
   }); page = await context.newPage(); page.setDefaultTimeout(60000); page.on('pageerror', e => errors.push(e.message));
   await page.goto(`${base}/sketch/${id}?gl-debug`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.__hatchi?.canvas.isShaderReady);
   if (!await page.evaluate(() => typeof window.AudioContext === 'function')) {
    const result={name,skipped:true,reason:'This installed browser build exposes no AudioContext'};results.push(result);console.log('CROSS BROWSER SKIPPED',JSON.stringify(result));continue;
   }
   await page.getByRole('button', {name:'Start playback',exact:true}).click();
   await page.waitForFunction(() => {const c=window.__hatchi.canvas; return [...c.audioTextures.values()].every(s=>s.ready) && c.audioTransport.running && c.time > 0.2;});
   const seek = async time => {await page.locator('#timecontrols-seek').evaluate((e,t)=>{e.value=String(t);e.dispatchEvent(new Event('input',{bubbles:true}));},time);await page.waitForFunction(t=>Math.abs(window.__hatchi.canvas.time-t)<.01,time);};
   await seek(299); const paused = await page.evaluate(() => {const c=window.__hatchi.canvas;const sources=[...c.audioTextures.values()];return {time:c.time,sources:sources.map(s=>({duration:s.reader.duration,time:s.update()[18],level:s.update()[1]})),shared:sources[0].reader===sources[2].reader,cache:c.audioTransport.readers.size};});
   assert(paused.shared); assert.equal(paused.cache,2); assert(paused.sources.every(s=>s.duration>=300&&Math.abs(s.time-299)<.02));
   await page.locator('#timecontrols-play').click(); await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running); await page.waitForTimeout(300);
   const before = await page.evaluate(()=>{const c=window.__hatchi.canvas;return {clock:c.audioTransport.context.currentTime,time:c.time};});
   await page.evaluate(()=>{const end=performance.now()+2200;while(performance.now()<end)Math.sqrt(Math.random());});
   await page.waitForTimeout(4000);
   const after = await page.evaluate(()=>{const c=window.__hatchi.canvas;return {clock:c.audioTransport.context.currentTime,time:c.time,states:[...c.audioTextures.values()].map(s=>({scheduled:s.scheduled,level:s.update()[1],audible:s.audible,peaks:[...s.playback].filter(e=>e.when<=c.audioTransport.context.currentTime&&e.end>c.audioTransport.context.currentTime).map(e=>e.source.buffer?.getChannelData(0).reduce((m,v)=>Math.max(m,Math.abs(v)),0))}))};});
   const drift=Math.abs((after.clock-before.clock)-(after.time-before.time));assert(drift<.15,JSON.stringify({before,after,drift})); assert(after.states.every(s=>s.scheduled&&s.level>0),JSON.stringify(after));
   await page.screenshot({path:join(output,`${name}.png`)});assert.deepEqual(errors,[]);
   const result={name,passed:true,durations:paused.sources.map(s=>s.duration),cache:paused.cache,shared:paused.shared,drift};results.push(result);console.log('CROSS BROWSER',JSON.stringify(result));
  } catch(error) {if(page)await page.screenshot({path:join(output,`${name}-failure.png`)}).catch(()=>{});const state=page?await page.evaluate(()=>{const c=window.__hatchi?.canvas;return c?{time:c.time,running:c.audioTransport.running,requested:c.audioTransport.requested,status:c.audioPlaybackStatus,context:c.audioTransport.context?.state,sources:[...c.audioTextures.values()].map(s=>({key:s.key,ready:s.ready,failed:s.failed,loading:s.loading,analysisError:s.analysisError,status:s.status}))}:null;}).catch(()=>null):null;results.push({name,passed:false,error:String(error),errors,state});console.log('CROSS BROWSER FAILED',name,String(error),JSON.stringify(state));}
  finally {await context?.close();await browser?.close();}
 }
} finally {const cleanup=await setup.request.delete(`${base}/api/sketches/${id}`);assert(cleanup.ok());await setupBrowser.close();await writeFile(join(output,'results-browsers.json'),JSON.stringify(results,null,2));}
assert(results.every(result=>result.passed||result.skipped),JSON.stringify(results));
