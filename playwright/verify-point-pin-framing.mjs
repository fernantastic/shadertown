import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:8790';
const browser=await chromium.launch({headless:false});
const results=[];const errors=[];
await mkdir('playwright/point-pins',{recursive:true});
const shader=`void main() {
 vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
 float d = length(p) - 0.18;
 //point p
 //circle d, p
 fragColor = vec4(mix(vec3(0.12,0.08,0.16),vec3(0.2,0.8,0.65),1.0-smoothstep(-0.002,0.002,d)),1.0);
}`;
async function state(page){return page.evaluate(()=>{
 const canvas=document.querySelector('#canvas');const b=canvas.getBoundingClientRect();const scale=getComputedStyle(canvas).objectFit==='contain'?Math.min(b.width/canvas.width,b.height/canvas.height):null;
 const out={left:b.left+(b.width-(scale===null?b.width:canvas.width*scale))/2,top:b.top+(b.height-(scale===null?b.height:canvas.height*scale))/2,width:scale===null?b.width:canvas.width*scale,height:scale===null?b.height:canvas.height*scale};
 const c=window.__hatchi.canvas; const crop=window.testCrop;
 const image=crop?{left:out.left+crop.x*out.width/canvas.width,top:out.top+(canvas.height-crop.y-crop.h)*out.height/canvas.height,width:crop.w*out.width/canvas.width,height:crop.h*out.height/canvas.height}:out;
 const left=Math.max(out.left,image.left),top=Math.max(out.top,image.top),right=Math.min(out.left+out.width,image.left+image.width),bottom=Math.min(out.top+out.height,image.top+image.height);
 return {image,visible:{left,top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)},points:c.samplePoints(.5,.5,false).points?.map(({coordinates,circle})=>({coordinates,circle})),overlays:[...document.querySelectorAll('.point-probe-pinned')].map(n=>{const dot=n.querySelector('.point-probe-dot').getBoundingClientRect();const svg=n.querySelector('svg').getBoundingClientRect();const e=n.querySelector('ellipse');return {hidden:n.hidden,labelHidden:n.querySelector(".point-probe-values").hidden,dotClipped:n.querySelector("svg").contains(n.querySelector(".point-probe-dot")),text:n.textContent,x:dot.left+dot.width/2,y:dot.top+dot.height/2,clip:{left:svg.left,top:svg.top,width:svg.width,height:svg.height},radius:e?{x:Number(e.getAttribute('rx')),y:Number(e.getAttribute('ry'))}:null};})};
});}
async function check(page,name){
 await page.waitForTimeout(700);
 const s=await state(page);assert.equal(s.points.length,2);
 for(let i=0;i<2;i++){
 const [u,v]=s.points[i].coordinates;const x=s.image.left+u*s.image.width,y=s.image.top+(1-v)*s.image.height;
 const visible=x>=s.visible.left&&x<=s.visible.left+s.visible.width&&y>=s.visible.top&&y<=s.visible.top+s.visible.height;
 const o=s.overlays.find(overlay=>overlay.text.startsWith(i===0?'p ':'d '));assert.equal(o.hidden,false,`${name}: geometry remains available for clipping ${i}`);assert.equal(!o.labelHidden,i===0&&visible,`${name}: label visibility ${i}`);assert(o.dotClipped,`${name}: dot shares the geometry clip ${i}`);
 assert(Math.abs(o.x-x)<0.1&&Math.abs(o.y-y)<0.1,`${name}: pin center ${i}`);
 if(i===1){const d=Number(/d \(([^)]+)\)/.exec(o.text)[1]);const r=Math.abs(d)*Math.min(s.image.width,s.image.height);assert(o.radius&&Math.abs(o.radius.x-r)<0.15&&Math.abs(o.radius.y-r)<0.15,`${name}: radius uses full image dimensions`);assert(Math.abs(o.clip.width-s.visible.width)<0.1&&Math.abs(o.clip.left-s.visible.left)<0.1,`${name}: circle clipping`);}
 }
 results.push({name,...s});await page.screenshot({path:`playwright/point-pins/${name}.png`});
}
try{
for(const dpr of [1,2]){
 const context=await browser.newContext({storageState:'playwright/.auth/point-circle-local.json',viewport:{width:1440,height:1000},deviceScaleFactor:dpr});let id;
 try{
 const response=await context.request.post(`${base}/api/sketches`,{data:{title:'Disposable point pin framing check',shader,tweaks:{main:"",baseline:{sketch:{},aspect:1.5,downsample:1},variations:{}}}});assert(response.ok(),await response.text());id=(await response.json()).sketch.id;
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(`${base}/sketch/${id}`,{waitUntil:'networkidle'});await page.locator('#canvas').waitFor();const editorButton=page.locator('#code-editor-button');if(await editorButton.isVisible())await editorButton.click();await page.getByRole('button',{name:'Debug',exact:true}).click();
 for(const [i,u,v] of [[0,.103456,.512345],[1,.623456,.512345]]){
 await page.locator('.point-test').nth(i).getByRole('button',{name:'Pin',exact:true}).click();await page.waitForTimeout(300);const {image}=await state(page);await page.evaluate(()=>window.addEventListener('click',event=>{window.testClick=[event.clientX,event.clientY];},{once:true,capture:true}));await page.mouse.click(image.left+u*image.width,image.top+(1-v)*image.height);await page.waitForFunction(n=>document.querySelectorAll('.point-probe-pinned').length===n,i+1);const s=await state(page);const click=await page.evaluate(()=>window.testClick);const expected=[(click[0]-image.left)/image.width,1-(click[1]-image.top)/image.height];assert(Math.abs(s.points[i].coordinates[0]-expected[0])<.000001&&Math.abs(s.points[i].coordinates[1]-expected[1])<.000001,`Six-decimal click precision ${JSON.stringify({actual:s.points[i].coordinates,expected})}`);
 }
 await page.mouse.move(20,20);await check(page,`dpr-${dpr}-normal`);
 await page.setViewportSize({width:1300,height:900});await check(page,`dpr-${dpr}-resized`);
 for(const [name,crop] of [['contain',{x:0,y:200,w:800,h:400}],['cover',{x:-400,y:0,w:1600,h:800}],['offset',{x:100,y:150,w:600,h:400}]]){
 await page.evaluate(crop=>{const c=window.__hatchi.canvas;c.setCaptureSize({width:800,height:800});c.setCaptureViewport(crop);document.querySelector('#canvas-parent').classList.add('letterboxed');window.testCrop=crop;},crop);
 await check(page,`dpr-${dpr}-${name}`);
 if(name==='contain'){
 const s=await state(page);await page.locator('.point-test').first().getByRole('button',{name:'Unpin',exact:true}).click();await page.waitForTimeout(300);await page.locator('.point-test').first().getByRole('button',{name:'Pin',exact:true}).click();await page.waitForTimeout(200);
 await page.mouse.click(s.image.left+s.image.width*.4,s.image.top-20);await page.waitForTimeout(200);assert.equal(await page.locator('.point-test').first().getByRole('button',{name:'Cancel',exact:true}).count(),1,'Capture letterbox click must not place pin');
 await page.mouse.click(s.image.left+.103456*s.image.width,s.image.top+(1-.512345)*s.image.height);await page.waitForTimeout(400);await page.mouse.move(20,20);await check(page,`dpr-${dpr}-contain-repinned`);
 }
 }
 await page.evaluate(()=>{const c=window.__hatchi.canvas;c.setCaptureSize(null);c.setCaptureViewport(null);document.querySelector('#canvas-parent').classList.remove('letterboxed');window.testCrop=null;c.passSettings.main.downsample=.5;});await check(page,`dpr-${dpr}-downsampled`);
 }finally{if(id){const deleted=await context.request.delete(`${base}/api/sketches/${id}`);assert(deleted.ok(),'Remove disposable local fixture');}await context.close();}
}
assert.deepEqual(errors,[]);await writeFile('playwright/point-pins/results.json',JSON.stringify({results,errors},null,2));console.log(`Passed ${results.length} live pin/circle framing checks, six-decimal click precision, and letterbox click rejection; no browser errors`);
}finally{await browser.close();}
