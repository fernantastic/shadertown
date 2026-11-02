import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
const base = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const browser = await chromium.launch({headless: process.env.HEADED !== '1'});
const context = await browser.newContext({storageState:process.env.STORAGE_STATE ?? 'playwright/.auth/intellisense-timings.json', viewport:{width:1500,height:1000}});
await context.addInitScript(() => {
  window.__queries=[];
  window.__queryDelay=0;
  const Original=window.Worker;
  window.Worker=class extends Original {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', ({data}) => { if(data.id) window.__queries.push({event:'response',id:data.id,error:data.error,count:data.result?.length,time:performance.now()}); });
    }
    postMessage(data,...args) {
      if(data.kind) window.__queries.push({event:'request',id:data.id,kind:data.kind,time:performance.now()});
      if(data.kind==='completion' && window.__queryDelay) setTimeout(()=>super.postMessage(data,...args),window.__queryDelay);
      else super.postMessage(data,...args);
    }
  };
});
await mkdir('playwright/intellisense-timings',{recursive:true});
const page=await context.newPage();
const errors=[]; page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.text().includes('IntelliSense'))errors.push(m.text());});
let id;
const results=[];
const source='uniform sampler2D u_dither_bayer_4x4;\nvec3 dither(in vec2 uv, in vec3 col, sampler2D s) {\n  return col;\n}\n// different dithering ditherSampler\n'+Array.from({length:43},(_,i)=>'// padding '+i).join('\n')+'\nvoid main() {\n  \n  vec3 col = vec3(0.);\n  fragColor = vec4(col, 1.);\n}';
try {
  const response=await context.request.post(base+'/api/sketches',{data:{title:'Disposable completion timing regression',shader:source,tweaks:{main:'',baseline:{},variations:{}}}});
  assert(response.ok(),await response.text());id=(await response.json()).sketch.id;
  await page.goto(base+'/sketch/'+id,{waitUntil:'networkidle'});
  if(await page.locator('#code-editor-button').isVisible())await page.locator('#code-editor-button').click();
  await page.locator('#code-editor-mount .monaco-editor').waitFor();
  await page.locator('#code-auto-input').uncheck();
  await page.locator('#code-suggestions-input').check();
  const textbox=page.locator('#code-editor-mount [role="textbox"]').first();
  await page.locator('#code-explain input').uncheck();
  const repeats=Number(process.env.REPEATS??2);
  for(let repeat=0;repeat<repeats;repeat++)for(const workerDelay of [0,100,300])for(const typingDelay of [0,15,60,180]) {
    await page.keyboard.press('Escape');await textbox.focus();await page.keyboard.press('Control+a');await page.keyboard.insertText(source);
    await page.keyboard.press('Control+End');await page.keyboard.press('ArrowUp');await page.keyboard.press('ArrowUp');await page.keyboard.press('ArrowUp');await page.keyboard.press('End');
    await page.waitForTimeout(150);
    await page.evaluate(delay=>{window.__queryDelay=delay;window.__queries=[];},workerDelay);
    await page.keyboard.type('di',{delay:typingDelay});
    await page.waitForTimeout(1600);
    const state=await page.evaluate(()=>({rows:[...document.querySelectorAll('.suggest-widget.visible .monaco-list-row')].map(n=>({text:n.textContent,icons:[...n.querySelectorAll('.codicon')].map(i=>i.className)})),details:[...document.querySelectorAll('.suggest-details')].filter(n=>n.checkVisibility()).map(n=>n.textContent),queries:window.__queries}));
    const pass=state.rows.some(r=>r.text.startsWith('dither')&&r.icons.some(i=>i.includes('symbol-method')||i.includes('symbol-function'))) && state.details.some(text=>/Source: This file \(Line 2\)/.test(text));
    results.push({repeat,workerDelay,typingDelay,pass,...state});
    console.log(JSON.stringify({repeat,workerDelay,typingDelay,pass,requests:state.queries.filter(q=>q.event==='request').length}));
    if(!pass)await page.screenshot({path:`playwright/intellisense-timings/failure-${repeat}-${workerDelay}-${typingDelay}.png`});
  }
  await page.screenshot({path:'playwright/intellisense-timings/after.png'});
  await page.keyboard.press('Tab');
  await page.waitForFunction(()=>[...document.querySelectorAll('#code-editor-mount .view-line')].some(n=>/^\s*dither\($/.test(n.textContent.replace(/\u00a0/g,' '))));
  await page.locator('.parameter-hints-widget.visible').waitFor();
  console.log('Tab accepts function with opening parenthesis and parameter hints');
  await page.keyboard.press('Escape');
  await textbox.focus();await page.keyboard.press('Control+a');await page.keyboard.insertText(source);
  await page.keyboard.press('Control+End');for(let i=0;i<3;i++)await page.keyboard.press('ArrowUp');await page.keyboard.press('End');
  await page.evaluate(()=>window.__queryDelay=300);
  await page.keyboard.type('d');await page.waitForTimeout(60);await page.keyboard.type('i');await page.waitForTimeout(40);await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.suggest-widget.visible').count(),0,'Escape keeps suggestions dismissed after a pending response');
  console.log('Escape keeps pending suggestions dismissed');
}finally {
  await writeFile(`playwright/intellisense-timings/${process.env.REPORT??'results'}.json`,JSON.stringify({results,errors},null,2));
  if(id)await context.request.delete(base+'/api/sketches/'+id);
  await browser.close();
}
assert(results.length && results.every(r=>r.pass),`${results.filter(r=>!r.pass).length}/${results.length} timings failed`);
assert.deepEqual(errors,[]);
