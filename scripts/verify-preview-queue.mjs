import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const base=process.env.BASE_URL??'http://localhost:3001';
if(!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw Error('Use a local test backend');
const browser=await chromium.launch({headless:false});
const context=await browser.newContext({storageState:process.env.STORAGE_STATE??'playwright/.auth/diagnostic-state.json',viewport:{width:1500,height:950}});
const page=await context.newPage();
page.setDefaultTimeout(10000);
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
const source=['void main() {','  float first = 0.25;',...Array(15).fill(''),'  float second = 0.5;',...Array(15).fill(''),'  float third = 0.75;','  fragColor = vec4(first, second, third, 1.0);','}'].join('\n');
let sketchId;
async function click(line,token){await page.evaluate(line=>testEditor.revealLineInCenter(line),line);await page.waitForTimeout(100);const xy=await page.evaluate(({line,token})=>{const ed=window.testEditor;ed.revealLineInCenter(line);const column=ed.getModel().getLineContent(line).indexOf(token)+2;const pos=ed.getScrolledVisiblePosition({lineNumber:line,column});const r=ed.getDomNode().getBoundingClientRect();return{x:r.left+pos.left+1,y:r.top+pos.top+8}},{line,token});await page.mouse.click(xy.x,xy.y)}
async function clickAway(){const xy=await page.evaluate(()=>{const pos=testEditor.getScrolledVisiblePosition({lineNumber:1,column:2});const r=testEditor.getDomNode().getBoundingClientRect();return{x:r.left+pos.left+1,y:r.top+pos.top+8}});await page.mouse.click(xy.x,xy.y);await page.locator('.code-scrubber').waitFor({state:'hidden'});}
async function ready(){await page.waitForFunction(()=>window.widget?.previewReady&&!window.canvas?.pendingRecompile)}
async function reset(){await click(1,'main');await page.evaluate(()=>{window.started=[];window.requests=[];window.holdNext=true});}
async function release(){await page.evaluate(()=>{const h=window.held;window.held=null;window.originalStart.apply(h.canvas,h.args)})}
async function request(line,token,count){await click(line,token);await page.waitForFunction(n=>window.requests.length>=n,count)}
try{
  const response=await context.request.post(`${base}/api/sketches`,{data:{title:'Disposable preview queue regression',shader:source,tweaks:{baseline:{sketch:{},passes:{}}}}});
  assert(response.ok(),await response.text());sketchId=(await response.json()).sketch.id;
  await page.goto(`${base}/sketch/${sketchId}`,{waitUntil:'networkidle'});
  await page.locator('.monaco-editor').waitFor();
  await page.evaluate(async()=>{
    const resource=s=>performance.getEntriesByType('resource').find(e=>e.name.includes(s)).name;
    const m=await import(resource('monaco-editor_esm_vs_editor_editor__api__js.js'));
    window.testEditor=m.editor.getEditors()[0];
    if(testEditor.getRawOptions().readOnly)throw Error('Fixture must be writable');
    const {ShaderCanvas}=await import(resource('/ShaderCanvas.ts'));
    const {ScrubberWidget}=await import(resource('/editor/ScrubberWidget.ts'));
    window.started=[];window.requests=[];window.holdNext=true;
    window.originalStart=ShaderCanvas.prototype.startShaderRecompile;
    ShaderCanvas.prototype.startShaderRecompile=function(...args){window.canvas=this;window.started.push(args[0]);if(window.holdNext){window.holdNext=false;window.held={canvas:this,args};return}return originalStart.apply(this,args)};
    const onCaret=ScrubberWidget.prototype.onCaret;
    ScrubberWidget.prototype.onCaret=function(...args){window.widget=this;if(!this.env.instrumented){this.env.instrumented=true;const compile=this.env.compileSource;this.env.compileSource=(source,signal)=>{const r={source,signal,resolved:false};window.requests.push(r);const promise=compile(source,signal);promise.then(value=>{r.resolved=true;r.ready=value},()=>{r.resolved=true});return promise}}return onCaret.apply(this,args)};
  });
  await request(2,'0.25',1);await request(18,'0.5',2);await request(34,'0.75',3);
  assert.deepEqual(await page.evaluate(()=>requests.map(r=>r.signal.aborted)),[true,true,false]);
  await release();await ready();
  assert.equal(await page.evaluate(()=>started.length),2);
  assert(await page.evaluate(()=>started[1].includes('float third = u_scrub_preview')));
  await page.waitForFunction(()=>canvas._gl.getUniform(canvas.program,canvas._gl.getUniformLocation(canvas.program,'u_scrub_preview'))===0.75);
  console.log('PASS latest queued target compiles; superseded target is skipped; latest uniform renders');

  await reset();await request(2,'0.25',1);await request(18,'0.5',2);await click(1,'main');
  await page.locator('.code-scrubber').waitFor({state:'hidden'});await release();await page.waitForFunction(()=>requests.every(r=>r.resolved));await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>started.length),1);
  console.log('PASS closing popup prevents queued preview from starting');

  await reset();await request(2,'0.25',1);await request(18,'0.5',2);
  await page.evaluate(()=>widget.env.recompile());await release();await page.waitForFunction(()=>started.length===2);await page.waitForFunction(()=>!canvas.pendingRecompile);
  assert(!await page.evaluate(()=>started[1].includes('u_scrub_preview')));
  console.log('PASS explicit buffer compile supersedes queued preview');

  await page.evaluate(()=>{window.started=[];window.requests=[];window.holdNext=false});
  await request(2,'0.25',1);await ready();
  await page.evaluate(()=>{window.started=[];window.requests=[]});
  const slider=page.locator('.code-scrubber input[type=range]').first();await slider.focus();await slider.press('ArrowRight');
  const chosen=await slider.inputValue();await clickAway();await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>started.length),0);
  assert.equal(await page.evaluate(()=>canvas._gl.getUniform(canvas.program,canvas._gl.getUniformLocation(canvas.program,'u_scrub_preview'))),Math.fround(Number(chosen)));
  assert(await page.evaluate(value=>testEditor.getValue().includes('float first = '+value),chosen));
  console.log('PASS dismissal cancels settle timer and retains chosen value in shader and text');

  await page.evaluate(source=>testEditor.setValue(source),source);await page.waitForTimeout(300);await page.waitForFunction(()=>!canvas.pendingRecompile);
  await reset();await request(2,'0.25',1);
  const pendingSlider=page.locator('.code-scrubber input[type=range]').first();await pendingSlider.focus();await pendingSlider.press('ArrowRight');
  const pendingChoice=await pendingSlider.inputValue();await clickAway();await release();await page.waitForFunction(()=>started.length===2);await page.waitForFunction(()=>!canvas.pendingRecompile);await page.waitForTimeout(100);
  assert(!await page.evaluate(()=>started[1].includes('u_scrub_preview')));
  assert(await page.evaluate(v=>testEditor.getValue().includes('float first = '+v),pendingChoice));
  console.log('PASS edits made before preview readiness receive their necessary final buffer compile');
  assert.deepEqual(errors,[]);
}finally{
  if(sketchId)assert((await context.request.delete(`${base}/api/sketches/${sketchId}`)).ok());
  await browser.close();
}



