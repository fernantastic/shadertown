import assert from 'node:assert/strict';
import { chromium, firefox, webkit, request } from 'playwright';
import { readFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const baseURL = 'http://127.0.0.1:3002';
const output = 'playwright/.auth/demo-gestures';
await mkdir(output, {recursive:true});
const api = await request.newContext({baseURL});
const credentials = JSON.parse((await readFile('playwright/.auth/demo-local-user.json','utf8')).replace(/^\uFEFF/,''));
assert.equal((await api.post('/api/auth/login',{data:credentials})).status(),200);
const {demo} = await (await api.post('/api/demos',{data:{title:'Gesture checks'}})).json();
const items = Array.from({length:3},()=>({id:randomUUID(),sketchId:null,duration:6,keyframes:Object.fromEntries(Array.from({length:14},(_,i)=>[`Uniforms / channel_${i}`,[{id:randomUUID(),time:1,value:1,interpolation:'linear'}]]))}));
assert.equal((await api.patch(`/api/demos/${demo.id}`,{data:{items}})).status(),200);
try {
  for (const [name,engine] of Object.entries({chromium,firefox,webkit})) {
    const browser = await engine.launch({ ...(name==='chromium'?{ignoreDefaultArgs:['--hide-scrollbars']}: {}) });
    try {
      const context = await browser.newContext({baseURL,storageState:await api.storageState(),viewport:{width:1440,height:1000}});
      await context.addInitScript(()=>localStorage.setItem('demo_panel_height','440'));
      const page = await context.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
      await page.goto(`/demo/${demo.shortId}`); await page.waitForFunction(()=>document.querySelector('.demo-status')?.textContent==='Buffered'); await page.locator('#loading-overlay').waitFor({state:'hidden'});
      let box = await page.locator('.demo-ruler-scroll').boundingBox();
      await page.mouse.move(box.x+box.width/2,box.y+10); await page.mouse.wheel(0,-250); await page.waitForTimeout(200);
      const scale=Number(await page.locator('.demo-timeline').getAttribute('data-pixels-per-second'));
      const tracks=await page.locator('.demo-timeline-scroll').boundingBox();
      await page.mouse.move(tracks.x+100,box.y+60); await page.mouse.wheel(150,0); await page.waitForTimeout(150);
      assert.ok(await page.locator('.demo-timeline-scroll').evaluate(e=>e.scrollLeft)>0);
      await page.mouse.wheel(0,130); await page.waitForTimeout(150);
      assert.ok(await page.locator('.demo-content').evaluate(e=>e.scrollTop)>0);
      assert.equal(Number(await page.locator('.demo-timeline').getAttribute('data-pixels-per-second')),scale);
      for(const top of [0,9999,0]){
        await page.locator('.demo-content').evaluate((e,top)=>e.scrollTop=top,top);
        const visible=await page.locator('.demo-horizontal-scroll').evaluate(e=>{const rect=e.getBoundingClientRect();const content=document.querySelector('.demo-content').getBoundingClientRect();return rect.top>=content.bottom-1&&rect.bottom<=document.querySelector('.demo-slots').getBoundingClientRect().top+1&&e.scrollWidth>e.clientWidth;});
        assert.ok(visible);
      }
      await page.screenshot({path:`${output}/${name}-desktop.png`});
      await page.setViewportSize({width:390,height:844}); await page.screenshot({path:`${output}/${name}-mobile.png`});
      assert.ok(await page.locator('#demo-panel').isVisible());
      assert.equal(errors.length,0,JSON.stringify(errors));
      console.log(`PASS ${name}: horizontal wheel, vertical wheel, pinned scrollbar, mobile layout`);
      if(name==='chromium'){
        const mobile=await browser.newContext({baseURL,storageState:await api.storageState(),viewport:{width:1000,height:700},hasTouch:true,isMobile:true});
        await mobile.addInitScript(()=>localStorage.setItem('demo_panel_height','400'));
        const touch=await mobile.newPage(); touch.on('pageerror',e=>errors.push(e.message)); await touch.goto(`/demo/${demo.shortId}`); await touch.waitForFunction(()=>document.querySelector('.demo-status')?.textContent==='Buffered'); await touch.locator('#loading-overlay').waitFor({state:'hidden'});
        const cdp=await mobile.newCDPSession(touch); const lane=await touch.locator('.demo-timeline-scroll').boundingBox();
        const point={x:lane.x+lane.width/2,y:lane.y+55,id:1};
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
        for(let i=1;i<=5;i++) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...point,x:point.x-i*15,y:point.y-i*7}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        assert.ok(await touch.locator('.demo-content').evaluate(e=>e.scrollTop)>10);
        const before=Number(await touch.locator('.demo-timeline').getAttribute('data-pixels-per-second'));
        const center=point.x,y=lane.y+30;
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:center-70,y,id:1},{x:center+70,y,id:2}]});
        for(let i=1;i<=5;i++) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:center-70-i*12,y,id:1},{x:center+70+i*12,y,id:2}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        assert.ok(Number(await touch.locator('.demo-timeline').getAttribute('data-pixels-per-second'))>before*1.3);
        assert.ok(await touch.locator('#demo-save').isDisabled());
        assert.equal(errors.length,0,JSON.stringify(errors));
        await touch.screenshot({path:`${output}/chromium-touch.png`});
        console.log('PASS Chromium: actual touch panning and pinch zoom without editing content');
        await mobile.close();
      }
    } finally {await browser.close();}
  }
} finally {await api.delete(`/api/demos/${demo.id}`);await api.dispose();}
