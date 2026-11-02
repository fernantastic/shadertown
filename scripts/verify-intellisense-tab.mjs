import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
const base=process.env.BASE_URL??'http://127.0.0.1:3002';
assert(['127.0.0.1','localhost'].includes(new URL(base).hostname));
const output='playwright/intellisense-tab';await mkdir(output,{recursive:true});
const browser=await chromium.launch();
const context=await browser.newContext({storageState:process.env.STORAGE_STATE??'playwright/.auth/intellisense-timings.json',viewport:{width:1500,height:1000}});
const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
let id;const results=[];
const prefix='vec3 dither(vec2 uv, vec3 col) { return col; }\nfloat ping() { return 1.; }\nvoid main() {\n';
const cases=[
  {name:'function-bare',input:'dith|',expected:'dither(|',label:'dither',hints:true},
  {name:'existing-open',input:'dith|(',expected:'dither(|',label:'dither',hints:true},
  {name:'existing-pair',input:'dith|()',expected:'dither(|)',label:'dither',hints:true},
  {name:'existing-arguments',input:'dith|(vec2(0.), vec3(1.));',expected:'dither(|vec2(0.), vec3(1.));',label:'dither',hints:true},
  {name:'space-before-open',input:'dith| (vec2(0.), vec3(1.));',expected:'dither(|vec2(0.), vec3(1.));',label:'dither',hints:true},
  {name:'builtin',input:'si|()',expected:'sin(|)',label:'sin',hints:true},
  {name:'constructor',input:'vec|()',expected:'vec3(|)',label:'vec3',hints:true},
  {name:'no-arguments',input:'pin|()',expected:'ping(|)',label:'ping',hints:true},
  {name:'variable',input:'u_tim|',expected:'u_time|',label:'u_time',hints:false},
  {name:'enter-unchanged',input:'dith|()',expected:'dither|()',label:'dither',key:'Enter',hints:false},
  {name:'two-cursors',input:'dith|()\n  dith|()',expected:'dither(|)\n  dither(|)',label:'dither',hints:true},
  {name:'mixed-cursors',input:'dith|\n  dith|()',expected:'dither(|\n  dither(|)',label:'dither',hints:true},
];
try{
  const response=await context.request.post(base+'/api/sketches',{data:{title:'Disposable Tab completion regression',shader:prefix+'  fragColor=vec4(1.);\n}',tweaks:{main:'',baseline:{},variations:{}}}});
  assert(response.ok(),await response.text());id=(await response.json()).sketch.id;
  await page.goto(base+'/sketch/'+id,{waitUntil:'networkidle'});
  if(await page.locator('#code-editor-button').isVisible())await page.locator('#code-editor-button').click();
  await page.locator('#code-editor-mount .monaco-editor').waitFor();
  await page.locator('#code-auto-input').uncheck();await page.locator('#code-suggestions-input').check();
  const api=await page.evaluate(()=>performance.getEntriesByType('resource').map(r=>r.name).find(n=>/monaco-editor.*editor[._].*api.*\.js/.test(n)));
  await page.evaluate(async url=>{const m=await import(url);window.__tabEditor=m.editor.getEditors().find(e=>e.getDomNode()?.closest('#code-editor-mount'));},api);
  for(let repeat=0;repeat<Number(process.env.REPEATS??1);repeat++)for(const test of cases){
    await page.keyboard.press('Escape');
    await page.evaluate(({prefix,input})=>{
      const e=window.__tabEditor;const lines=input.split('\n');const selections=lines.map((line,i)=>({selectionStartLineNumber:4+i,selectionStartColumn:3+line.indexOf('|'),positionLineNumber:4+i,positionColumn:3+line.indexOf('|')}));
      e.setValue(prefix+lines.map(line=>'  '+line.replace('|','')).join('\n')+'\n}');e.setSelections(selections);e.focus();e.trigger('regression','editor.action.triggerSuggest',{});
    },{prefix,input:test.input});
    const row=page.locator('.suggest-widget.visible .monaco-list-row').filter({has:page.locator('.label-name',{hasText:new RegExp('^'+test.label+'$')})});
    await row.first().waitFor();
    for(let count=0;count<50;count++){
      const focused=await page.locator('.suggest-widget.visible .monaco-list-row.focused .label-name').textContent();if(focused===test.label)break;
      await page.keyboard.press('ArrowDown');
    }
    assert.equal(await page.locator('.suggest-widget.visible .monaco-list-row.focused .label-name').textContent(),test.label);
    await page.keyboard.press(test.key??'Tab');
    const actual=await page.evaluate(()=>{const e=window.__tabEditor;const model=e.getModel();const lines=model.getLinesContent().slice(3,-1);for(const selection of e.getSelections()){const i=selection.positionLineNumber-4;const column=selection.positionColumn-1;lines[i]=lines[i].slice(0,column)+'|'+lines[i].slice(column);}return lines.map(line=>line.slice(2)).join('\n');});
    let hints=true;if(test.hints){try{await page.locator('.parameter-hints-widget.visible').waitFor({timeout:2000});}catch{hints=false;}}
    const before=prefix+test.input.split('\n').map(line=>'  '+line.replace('|','')).join('\n')+'\n}';
    await page.keyboard.press('Control+z');
    const undo=await page.evaluate(()=>window.__tabEditor.getValue());
    const pass=actual===test.expected&&hints&&undo===before;
    results.push({name:test.name,repeat,pass,actual,expected:test.expected,hints,undoRestored:undo===before});console.log(JSON.stringify(results.at(-1)));
    if(!pass)await page.screenshot({path:output+'/'+test.name+'.png'});
  }
}finally{
  await writeFile(output+'/'+(process.env.REPORT??'results')+'.json',JSON.stringify({results,errors},null,2));
  if(id)await context.request.delete(base+'/api/sketches/'+id);await browser.close();
}
assert(results.length&&results.every(r=>r.pass),`${results.filter(r=>!r.pass).length}/${results.length} cases failed`);assert.deepEqual(errors,[]);
