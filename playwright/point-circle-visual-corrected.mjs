import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
const browser = await chromium.launch({headless:false});
const context = await browser.newContext({storageState:"playwright/.auth/point-circle-local.json",viewport:{width:1440,height:1000}});
const page = await context.newPage();
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await mkdir('playwright/point-circle-target/corrected',{recursive:true});
const original = (await (await context.request.get('http://127.0.0.1:8790/api/sketches/qrjdj')).json()).sketch;
const response = await context.request.post('http://127.0.0.1:8790/api/sketches', {data:{title:'Disposable qrjdj circle coordinate check',shader:original.shader.replace('//point-circle d','//point-circle d, p'),tweaks:original.tweaks}});
if(!response.ok())throw Error(await response.text());
const copy=(await response.json()).sketch;
try {
 await page.goto(`http://127.0.0.1:8790/sketch/${copy.id}`,{waitUntil:'networkidle'});
 await page.locator('#canvas').waitFor({timeout:30000});

 const button=page.locator('#code-editor-button');if(await button.isVisible())await button.click();
 await page.waitForTimeout(1500);
 const data=await page.evaluate(()=>({body:document.body.innerText,points:window.__hatchi.canvas.samplePoints(.5,.5,false)?.points}));
 await writeFile('playwright/point-circle-target/corrected/sketch-inspection.json',JSON.stringify(data,null,2));
 const samples=[];
 for(const [name,x,y] of [['center',.5,.5],['right',.65,.5],['left',.35,.5],['upper',.5,.7],['lower',.5,.3],['diagonal',.65,.65]]) {
  const rect=await page.locator('#canvas').evaluate(canvas=>{const r=canvas.getBoundingClientRect();const scale=getComputedStyle(canvas).objectFit==='contain'?Math.min(r.width/canvas.width,r.height/canvas.height):null;const w=scale===null?r.width:canvas.width*scale;const h=scale===null?r.height:canvas.height*scale;return {left:r.left+(r.width-w)/2,top:r.top+(r.height-h)/2,width:w,height:h};});
  await page.mouse.move(rect.left+x*rect.width,rect.top+(1-y)*rect.height);
  await page.waitForTimeout(700);
  samples.push({name,x,y,overlays:await page.locator('.point-probe').evaluateAll(nodes=>nodes.filter(n=>!n.hidden).map(n=>({text:n.textContent,svg:n.querySelector('svg')?.outerHTML})))});
  await page.screenshot({path:`playwright/point-circle-target/corrected/${name}.png`});
 }
 await writeFile('playwright/point-circle-target/corrected/visual-samples.json',JSON.stringify({samples,errors},null,2));
 console.log('Captured six visual samples; local database');
} finally { await context.request.delete(`http://127.0.0.1:8790/api/sketches/${copy.id}`); await browser.close(); }
