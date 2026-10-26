import { chromium } from 'playwright';
const browser = await chromium.launch();
const context = await browser.newContext({storageState:'playwright/.auth/point-circle-local.json',viewport:{width:1440,height:1000}});
const page = await context.newPage();
page.on('pageerror',e=>console.log('PAGEERROR',e.message));
const shader = `vec4 render(vec2 p) {
 p *= 1.568;
 float d1 = length(p) - 0.219;
 //point-circle d1, p
 //point-circle(0.75, 0.5) d1, p
 //point-circle 0.1
 //point p
 return vec4(vec3(d1 > 0.0 ? 0.1 : 0.9), 1.0);
}
void main() {
 vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x,u_resolution.y);
 fragColor = render(st);
}`;
const response = await context.request.post('http://127.0.0.1:8790/api/sketches',{data:{title:'Point circle local test',shader,tweaks:{main:'',baseline:{sketch:{},aspect:1.5,downsample:1},variations:{}}}});
const body = await response.json(); console.log('CREATE',response.status(),JSON.stringify(body).slice(0,200));
await page.goto(`http://127.0.0.1:8790/sketch/${body.sketch.id}`,{waitUntil:'networkidle'});
await page.locator('#canvas').waitFor();
await page.waitForTimeout(2500);
console.log(await page.evaluate(()=>({hatchi:Object.keys(window.__hatchi??{}),buttons:[...document.querySelectorAll('button')].filter(n=>n.checkVisibility()).map(n=>({id:n.id,text:n.textContent})),code:document.querySelector('#code-panel')?.checkVisibility(),status:document.querySelector('#code-status')?.textContent})));
const b=page.locator('#code-editor-button');if(await b.isVisible())await b.click();
const rect=await page.locator('#canvas').boundingBox(); await page.mouse.move(rect.x+rect.width*.65,rect.y+rect.height*.5);await page.waitForTimeout(2000);
console.log(await page.evaluate(()=>({overlays:[...document.querySelectorAll('.point-probe')].map(n=>({hidden:n.hidden,text:n.textContent,html:n.querySelector('svg')?.outerHTML})),status:document.querySelector('#code-status')?.textContent, canvas:{width:document.querySelector('#canvas').width,height:document.querySelector('#canvas').height}})));
await page.screenshot({path:'playwright/point-circle-initial.png'});
await browser.close();
