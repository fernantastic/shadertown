import assert from 'node:assert/strict';
import {chromium,request} from 'playwright';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
const baseURL='http://127.0.0.1:3002',output='playwright/.auth/merge-demo-audio';await mkdir(output,{recursive:true});
const api=await request.newContext({baseURL});const creds=JSON.parse((await readFile('playwright/.auth/demo-local-user.json','utf8')).replace(/^\uFEFF/,''));assert.equal((await api.post('/api/auth/login',{data:creds})).status(),200);
const browser=await chromium.launch();const ids={};let page;const errors=[],checks=[];
const check=(name,value=true)=>{assert.ok(value,name);checks.push(name);console.log('PASS',name);};
const rate=8000,wav=Buffer.alloc(44+rate*12*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);for(let i=0;i<rate*12;i++)wav.writeInt16LE(Math.sin(i/8)*12000,44+i*2);
async function json(path,method='GET',data,status=200){const r=await api.fetch(path,{method,data});const body=await r.json();assert.equal(r.status(),status,JSON.stringify(body));return body;}
try{
 const audio={source:`${baseURL}/merge-tone.wav`,volume:.2,bpm:120,bpm_samples_delay:0,loop:true};
 const sketch=(await json('/api/sketches','POST',{title:'Disposable merged demo audio',shader:'uniform sampler2D u_audio_music; void main(){AudioHelper a=read_audio_data(u_audio_music);fragColor=vec4(a.isActive,a.volume,0.,1.);}',tweaks:{baseline:{sketch:{Uniforms:{u_audio_music:audio}}}},isDraft:false},201)).sketch;ids.sketch=sketch.id;
 const demo=(await json('/api/demos','POST',{title:'Disposable merged transport'},201)).demo;ids.demo=demo.id;
 await json(`/api/demos/${demo.id}`,'PATCH',{items:[0,1].map(()=>({id:randomUUID(),sketchId:sketch.id,duration:4})),fadeInDuration:0,fadeOutDuration:0,audio:{...audio,startTime:1,duration:6,fadeInOut:true,fadeInDuration:.2,fadeOutDuration:.2}});
 const context=await browser.newContext({baseURL,storageState:await api.storageState(),viewport:{width:1440,height:1000}});
 await context.route('**/merge-tone.wav',route=>{const range=route.request().headers().range?.match(/bytes=(\d+)-(\d*)/),start=range?Number(range[1]):0,end=range?.[2]?Math.min(wav.length-1,Number(range[2])):wav.length-1;return route.fulfill({status:range?206:200,contentType:'audio/wav',headers:{'accept-ranges':'bytes',...(range?{'content-range':`bytes ${start}-${end}/${wav.length}`}:{})},body:wav.subarray(start,end+1)});});
 page=await context.newPage();page.on('pageerror',e=>errors.push(e.stack));await page.goto(`/demo/${demo.shortId}?gl-debug`);await page.waitForFunction(()=>document.querySelector('.demo-status')?.textContent==='Buffered');await page.locator('#loading-overlay').waitFor({state:'hidden'});
 await page.evaluate(()=>{window.mergeTransports=new Set();const AudioTransport=window.__hatchi.canvas.audioTransport.constructor;const tick=AudioTransport.prototype.tick;AudioTransport.prototype.tick=function(...args){window.mergeTransports.add(this);return tick.apply(this,args);};});
 const seek=async time=>{const ruler=await page.locator('.demo-ruler-scroll').boundingBox(),pps=Number(await page.locator('.demo-timeline').getAttribute('data-pixels-per-second'));await page.mouse.click(ruler.x+time*pps,ruler.y+10);await page.waitForFunction(t=>Math.abs(parseFloat(document.querySelector('#demo-panel .tl-time').textContent)-t)<.03,time);};
 await seek(2);await page.getByRole('button',{name:'Play demo',exact:true}).click();
 await page.waitForFunction(()=>{const tracks=[...window.mergeTransports].flatMap(t=>[...t.tracks]);return tracks.some(s=>s.uniformName==='u_audio_music'&&s.scheduled)&&tracks.some(s=>s.uniformName.startsWith('demo_audio_')&&s.scheduled);});
 await page.waitForTimeout(300);
 check('Soundtrack and sketch audio both stay scheduled during demo playback',await page.evaluate(()=>{const tracks=[...window.mergeTransports].flatMap(t=>[...t.tracks]);return tracks.filter(s=>s.key).every(s=>s.scheduled&&!s.failed);}));
 await page.evaluate(async()=>{await Promise.all([...window.mergeTransports].filter(t=>t.context).map(t=>t.context.suspend()));});
 await page.waitForTimeout(450);
 await page.evaluate(async()=>{await Promise.all([...window.mergeTransports].filter(t=>t.context).map(t=>t.context.resume()));});
 await page.waitForFunction(()=>[...window.mergeTransports].filter(t=>[...t.tracks].some(s=>s.key)).every(t=>t.running&&[...t.tracks].filter(s=>s.key).every(s=>Math.abs(t.position()-s.time)<.2)),undefined,{timeout:2500});
 check('Soundtrack and sketch audio resynchronize after AudioContext suspension');
 await page.getByRole('button',{name:'Pause demo',exact:true}).click();await page.waitForTimeout(30);
 check('Pausing a demo stops all scheduled audio',await page.evaluate(()=>[...window.mergeTransports].every(t=>[...t.tracks].every(s=>!s.scheduled))));
 await seek(3.7);await page.getByRole('button',{name:'Play demo',exact:true}).click();
 await page.waitForFunction(()=>parseFloat(document.querySelector('#demo-panel .tl-time').textContent)>4.3);
 check('Repeated sketch audio restarts at clip-local time',await page.evaluate(()=>{const sources=[...window.mergeTransports].flatMap(t=>[...t.tracks]);const sketch=sources.find(s=>s.uniformName==='u_audio_music');const soundtrack=sources.find(s=>s.uniformName.startsWith('demo_audio_'));return sketch.scheduled&&sketch.time<1.5&&soundtrack.time>3;}));
 await page.getByRole('button',{name:'Pause demo',exact:true}).click();await seek(6);await page.getByRole('button',{name:'Play demo',exact:true}).click();await page.waitForFunction(()=>parseFloat(document.querySelector('#demo-panel .tl-time').textContent)>7.1);
 check('Audio clip end stops soundtrack while sketch audio continues',await page.evaluate(()=>{const sources=[...window.mergeTransports].flatMap(t=>[...t.tracks]);return !sources.find(s=>s.uniformName.startsWith('demo_audio_')).scheduled&&sources.find(s=>s.uniformName==='u_audio_music').scheduled;}));
 await page.waitForFunction(()=>parseFloat(document.querySelector('#demo-panel .tl-time').textContent)===8);
 check('Demo end stops all audio',await page.evaluate(()=>[...window.mergeTransports].every(t=>[...t.tracks].every(s=>!s.scheduled))));
 check('No uncaught browser errors',errors.length===0);await page.screenshot({path:`${output}/ended.png`});await writeFile(`${output}/report.json`,JSON.stringify({checks,errors},null,2));
}catch(error){console.error(error.stack);console.log('test errors',JSON.stringify(errors),'url',page?.url());if(page)await page.screenshot({path:`${output}/failure.png`}).catch(()=>{});await writeFile(`${output}/report.json`,JSON.stringify({checks,errors,failure:error.stack},null,2));process.exitCode=1;}
finally{await browser.close();if(ids.demo)await api.delete(`/api/demos/${ids.demo}`);if(ids.sketch)await api.delete(`/api/sketches/${ids.sketch}`);await api.dispose();}
