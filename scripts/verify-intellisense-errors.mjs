import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
const base = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['localhost','127.0.0.1'].includes(new URL(base).hostname));
const output = 'playwright/intellisense-errors';
await mkdir(output,{recursive:true});
const browser = await chromium.launch();
const context = await browser.newContext({storageState:process.env.STORAGE_STATE ?? 'playwright/.auth/intellisense-timings.json',viewport:{width:1500,height:1000}});
await context.route('**/features.json',async route=>{
  const response=await route.fetch();const features=await response.json();
  await route.fulfill({response,json:{...features,intellisenseSettings:{...features.intellisenseSettings,floatingPopupStaysOnCaret:true}}});
});
const page = await context.newPage();
const errors=[];page.on('pageerror',error=>errors.push(error.message));
page.on('console',message=>{if(message.type()==='warning'&&message.text().includes('IntelliSense'))errors.push(message.text());});
const results=[];let id;
const source = error => `// Our dithering function
vec3 dither(vec2 uv, vec3 col) { return col; }
void main() {
  vec3 before = dither(vec2(0.), vec3(0.));
  ${error}
  vec3 after = dither(vec2(1.), before);
  fragColor = vec4(after, 1.);
}`;
try {
  const response=await context.request.post(base+'/api/sketches',{data:{title:'Disposable compiler error explanations',shader:source(''),tweaks:{main:'',baseline:{},variations:{}}}});
  assert(response.ok(),await response.text());id=(await response.json()).sketch.id;
  await page.goto(base+'/sketch/'+id,{waitUntil:'networkidle'});
  if(await page.locator('#code-editor-button').isVisible())await page.locator('#code-editor-button').click();
  await page.locator('#code-editor-mount .monaco-editor').waitFor();
  await page.locator('#code-auto-input').uncheck();
  await page.locator('#code-suggestions-input').check();
  await page.locator('#code-explain input').check();
  const api=await page.evaluate(()=>performance.getEntriesByType('resource').map(r=>r.name).find(n=>/monaco-editor.*editor[._].*api.*\.js/.test(n)));
  assert(api,'Monaco API resource');
  await page.evaluate(async url=>{const monaco=await import(url);window.__errorEditor=monaco.editor.getEditors().find(e=>e.getDomNode()?.closest('#code-editor-mount'));},api);
  const set=async value=>{await page.keyboard.press('Escape');await page.mouse.move(1400,900);await page.evaluate(value=>{const e=window.__errorEditor;e.setValue(value);e.setPosition({lineNumber:8,column:1});e.focus();},value);};
  const caret=async(lineNumber,column)=>page.evaluate(position=>{const e=window.__errorEditor;e.setPosition(position);e.revealPositionInCenterIfOutsideViewport(position);e.focus();}, {lineNumber,column});
  const check=async(name,selector,expected)=>{
    let pass=true;try{await page.locator(selector).filter({hasText:expected}).first().waitFor({timeout:2500});}catch{pass=false;}
    const text=await page.locator(selector).allTextContents();results.push({name,pass,text});console.log(JSON.stringify({name,pass}));
    if(pass && name==='syntax-after-hover')await page.screenshot({path:output+'/after-syntax-hover.png'});
    if(!pass)await page.screenshot({path:output+'/'+name+'.png'});
  };
  for(const [name,error] of [['valid',''],['reserved','gl_DepthRangeParameters;'],['unknown','invalid_token;'],['syntax','float broken = ;'],['unclosed','vec3(']]) {
    await set(source(error));await page.locator('#code-compile').click();
    if(error)await page.locator('#code-status.error').waitFor();
    else await page.waitForFunction(()=>!document.querySelector('#code-status')?.classList.contains('error'));
    results.push({name:name+'-compiler',pass:true,text:await page.locator('#code-status').innerText()});
    for(const [label,line,column,word,expected] of [['before',4,19,'dither','Our dithering function'],['after',6,18,'dither','Our dithering function'],...(name==='reserved'?[['reserved',5,8,'gl_DepthRangeParameters','struct gl_DepthRangeParameters']]:[])]) {
      await page.mouse.move(1400,900);await caret(line,column);
      await check(name+'-'+label+'-caret','#code-explanation',expected);
      await check(name+'-'+label+'-floating','[data-popup-trigger="caret:0"]',expected);
      const token=page.locator('#code-editor-mount .view-line').filter({hasText:word}).locator('span').filter({hasText:new RegExp('^'+word+'$')}).last();
      if(label==='before')await page.locator('#code-editor-mount .view-line').filter({hasText:'vec3 before'}).locator('span').filter({hasText:/^dither$/}).last().hover();
      else await token.hover();
      await check(name+'-'+label+'-hover','[data-popup-trigger="hover"]',expected);
    }
    await caret(6,23);await page.keyboard.press('Control+Shift+Space');
    await check(name+'-signature','.parameter-hints-widget.visible','dither');
    if(error)assert(await page.locator('#code-status.error').count(),'Compiler error remains visible during explanations');
    assert.equal(await page.evaluate(()=>window.__errorEditor.getValue()),source(error),'Analysis preserves the shader, including the compiler error');
    await page.keyboard.press('Escape');await caret(8,1);await page.keyboard.press('Home');
    await page.evaluate(()=>{const e=window.__errorEditor;e.setPosition({lineNumber:6,column:3});e.executeEdits('regression',[{range:{startLineNumber:6,startColumn:3,endLineNumber:6,endColumn:3},text:'di'}]);e.setPosition({lineNumber:6,column:5});e.trigger('regression','editor.action.triggerSuggest',{});});
    await check(name+'-suggestions','.suggest-widget.visible','dither');
    await check(name+'-details','.suggest-details','Our dithering function');
  }
} finally {
  await writeFile(output+'/'+(process.env.REPORT??'results')+'.json',JSON.stringify({results,errors},null,2));
  if(id)await context.request.delete(base+'/api/sketches/'+id);
  await browser.close();
}
assert(results.every(result=>result.pass),`${results.filter(r=>!r.pass).length} checks failed`);
assert.deepEqual(errors,[]);
