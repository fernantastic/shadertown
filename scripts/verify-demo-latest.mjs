import assert from 'node:assert/strict';
import { chromium, request } from 'playwright';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
const baseURL='http://127.0.0.1:3002', output='playwright/.auth/demo-latest'; await mkdir(output,{recursive:true});
const api=await request.newContext({baseURL}); const credentials=JSON.parse((await readFile('playwright/.auth/demo-local-user.json','utf8')).replace(/^\uFEFF/,''));
assert.equal((await api.post('/api/auth/login',{data:credentials})).status(),200);
const browser=await chromium.launch({ignoreDefaultArgs:['--hide-scrollbars']}); const checks=[],errors=[],fixtures={demos:[],sketches:[]}; let page;
const check=(name,value=true)=>{assert.ok(value,name);checks.push(name);console.log('PASS',name);};
async function json(path,method='GET',data,status=200){const response=await api.fetch(path,{method,data});const body=await response.json();assert.equal(response.status(),status,JSON.stringify(body));return body;}
async function cleanSave(){if(await page.locator('#demo-sidebar-save').isEnabled())await page.locator('#demo-sidebar-save').click();await page.waitForFunction(()=>!document.querySelector('#demo-sidebar-save').classList.contains('dirty'));}
try{
 const context=await browser.newContext({baseURL,storageState:await api.storageState(),viewport:{width:1440,height:1000}});await context.addInitScript(()=>localStorage.setItem('demo_panel_height','400'));
 const source=(await json('/api/sketches','POST',{title:`Latest demo checks ${randomUUID().slice(0,6)}`,shader:'uniform float u_amount;\nvoid main(){fragColor=vec4(u_amount,0.,0.,1.);}',tweaks:{baseline:{}},isDraft:false},201)).sketch;fixtures.sketches.push(source.id);
 const demo=(await json('/api/demos','POST',{title:'Latest interactions'},201)).demo;fixtures.demos.push(demo.id);
 const frames=[{id:randomUUID(),time:1,value:.2,interpolation:'ease-in-out'},{id:randomUUID(),time:5,value:1,interpolation:'linear'}];
 await json(`/api/demos/${demo.id}`,'PATCH',{fadeInDuration:0,fadeOutDuration:0,items:[0,1].map(()=>({id:randomUUID(),sketchId:source.id,duration:6,fadeInDuration:2,fadeOutDuration:2,keyframes:{'Uniforms / u_amount':structuredClone(frames).map(frame=>({...frame,id:randomUUID()}))}}))});
 await context.addInitScript(()=>{window.demoClickEvents=[];for(const type of ['pointerdown','pointerup','click','dblclick'])document.addEventListener(type,event=>window.demoClickEvents.push({type,x:event.clientX,y:event.clientY,target:event.target.getAttribute?.('class'),detail:event.detail}),true);});
 page=await context.newPage();page.on('pageerror',e=>errors.push(e.stack));await page.goto(`/demo/${demo.shortId}`);await page.waitForFunction(()=>document.querySelector('.demo-status')?.textContent==='Buffered');await page.locator('#loading-overlay').waitFor({state:'hidden'});
 const sidebar=page.locator('#code-sketch-view');check('Unselected cover is empty',await sidebar.locator('button:visible,h2:visible,hr:visible,ol:visible,ul:visible').count()===0);
 await page.getByRole('button',{name:'+ Add sketch at end',exact:true}).click();const picker=page.frameLocator('.demo-picker iframe');await picker.locator(`a[href="/sketch/${source.shortId}"] .library-card-title`).click();await page.locator('.demo-picker').waitFor({state:'detached'});
 await page.waitForFunction(()=>Math.abs(parseFloat(document.querySelector('#demo-panel .tl-time').textContent)-14)<.01);
 check('Adding sketch seeks to clip start plus fade-in',await page.locator('.demo-clip.active').getAttribute('data-index')==='2');
 await sidebar.getByRole('button',{name:'Remove',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.demo-clip').length===2);await page.getByRole('button',{name:'Zoom All',exact:true}).click();
 const scale=Number(await page.locator('.demo-timeline').getAttribute('data-pixels-per-second'));
 const lane=page.locator('.demo-clip-keyframes[data-index="0"] .demo-keyframes-row').first();await lane.scrollIntoViewIfNeeded();const bounds=await lane.boundingBox();const tracks=await page.locator('.demo-timeline-scroll').boundingBox();
 await page.mouse.dblclick(tracks.x+scale*3,bounds.y+bounds.height/2);
 await page.waitForFunction(()=>document.querySelectorAll('.demo-keyframe').length===5,undefined,{timeout:4000});
 check('Double-click uniform lane adds and selects one keyframe',await sidebar.getByRole('heading',{name:'Uniform: u_amount',exact:true}).isVisible()&&await page.locator('.demo-clip.active').count()===0);
 await cleanSave();const saved=(await json(`/api/demos/${demo.id}`)).demo;const added=saved.items[0].keyframes['Uniforms / u_amount'].find(frame=>Math.abs(frame.time-3)<.01);
 check('Added keyframe uses sampled value and default easing',added&&Math.abs(added.value-.6)<.001&&added.interpolation==='ease-in-out');
 await page.keyboard.press('Control+z');check('Undo removes double-click keyframe',await page.locator('.demo-keyframe').count()===4);await page.keyboard.press('Control+Shift+z');check('Redo restores double-click keyframe',await page.locator('.demo-keyframe').count()===5);await cleanSave();
 const ruler=await page.locator('.demo-ruler-scroll').boundingBox();await page.mouse.click(ruler.x+scale*3,ruler.y+10);await page.waitForFunction(()=>Math.abs(parseFloat(document.querySelector('#demo-panel .tl-time').textContent)-3)<.01);
 const oldPosition=await page.locator('.demo-timeline').evaluate(e=>Number(e.querySelector('.demo-playhead').getAttribute('x1'))-e.parentElement.scrollLeft);
 await page.getByRole('slider',{name:'Timeline zoom',exact:true}).evaluate(e=>{e.value='180';e.dispatchEvent(new Event('input',{bubbles:true}));});
 const newPosition=await page.locator('.demo-timeline').evaluate(e=>Number(e.querySelector('.demo-playhead').getAttribute('x1'))-e.parentElement.scrollLeft);
 check('Zoom slider keeps playhead screen position',Math.abs(oldPosition-newPosition)<1);
 check('Selected sketch keyframe rows get orange tint',await page.locator('.demo-clip-keyframes.active').count()===1&&await page.locator('.demo-clip-keyframes.active .demo-keyframes-row > rect').first().evaluate(e=>getComputedStyle(e).fill)!==await page.locator('.demo-clip-keyframes:not(.active) .demo-keyframes-row > rect').first().evaluate(e=>getComputedStyle(e).fill));
 const buttonScale=await sidebar.getByRole('button',{name:'Edit sketch',exact:true}).evaluate(e=>getComputedStyle(e).transform);check('Edit sketch uses 60% of previous scale',buttonScale==='matrix(1.2, 0, 0, 1.2, 0, 0)');
 await page.screenshot({path:`${output}/zoom-at-playhead.png`});
 const scroll=page.locator('.demo-timeline-scroll'),scrollBefore=await scroll.evaluate(e=>e.scrollLeft);const trackBounds=await scroll.boundingBox();const x=trackBounds.x+220,y=trackBounds.y+30;
 await page.mouse.move(x,y);await page.keyboard.down('Space');check('Holding Space shows hand cursor',await page.evaluate(({x,y})=>getComputedStyle(document.elementFromPoint(x,y)).cursor,{x,y})==='grab');
 await page.mouse.down();check('Dragging with Space shows grabbing cursor',await scroll.evaluate(e=>e.closest('.demo-timeline-body').classList.contains('demo-space-dragging')));
 await page.mouse.move(x-110,y,{steps:10});await page.mouse.up();await page.keyboard.up('Space');
 check('Space drag pans without moving playhead or changing selection',Math.abs((await scroll.evaluate(e=>e.scrollLeft))-scrollBefore-110)<2&&Math.abs(parseFloat(await page.locator('#demo-panel .tl-time').textContent())-3)<.01&&await page.locator('.demo-clip.active').getAttribute('data-index')==='0');
 check('Space drag does not play or mark demo dirty',await page.locator('#demo-sidebar-save').isDisabled()&&!await page.locator('.demo-timeline-body').evaluate(e=>e.classList.contains('demo-space-pan')));
 await page.keyboard.press('Space');await page.waitForFunction(()=>parseFloat(document.querySelector('#demo-panel .tl-time').textContent)>3.1);await page.keyboard.press('Space');
 check('Quick Space tap still toggles playback',true);
 await page.keyboard.down('Space');await page.waitForTimeout(400);const beforeHold=parseFloat(await page.locator('#demo-panel .tl-time').textContent());await page.keyboard.up('Space');await page.waitForTimeout(150);
 check('Long Space hold without drag does not toggle playback',Math.abs(parseFloat(await page.locator('#demo-panel .tl-time').textContent())-beforeHold)<.02);
 await page.keyboard.down('Space');await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await page.keyboard.up('Space');check('Window blur clears hand mode',!await page.locator('.demo-timeline-body').evaluate(e=>e.classList.contains('demo-space-pan')));
 await page.screenshot({path:`${output}/after-pan.png`});check('No browser exceptions',errors.length===0);await writeFile(`${output}/report.json`,JSON.stringify({checks,errors},null,2));
}catch(error){console.error(error.stack);if(page) console.log('event log',JSON.stringify(await page.evaluate(()=>window.demoClickEvents.slice(-14))));if(page)await page.screenshot({path:`${output}/failure.png`}).catch(()=>{});await writeFile(`${output}/report.json`,JSON.stringify({checks,errors,failure:error.stack},null,2));process.exitCode=1;}
finally{await browser.close();for(const id of fixtures.demos)await api.delete(`/api/demos/${id}`);for(const id of fixtures.sketches)await api.delete(`/api/sketches/${id}`);await api.dispose();}

