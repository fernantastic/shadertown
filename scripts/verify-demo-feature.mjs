import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const base=process.env.BASE_URL??'http://localhost:3001';
if(!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw Error('Use a local test backend');
const browser=await chromium.launch({headless:false});
const context=await browser.newContext({storageState:process.env.STORAGE_STATE??'playwright/.auth/diagnostic-state.json',viewport:{width:1500,height:950}});
const page=await context.newPage();
page.setDefaultTimeout(15000);
const errors=[];
const ids=new Set();
let demoListRequests=0;
page.on('pageerror',e=>errors.push(e.message));
page.on('request',request=>{if(new URL(request.url()).pathname==='/api/demos'&&request.method()==='GET')demoListRequests++});
const features=JSON.parse(await readFile('public/features.json','utf8'));
async function hidden(){assert.equal(await page.locator('#browse-new-demo').isVisible(),false);assert.equal(await page.locator('#library-tabs [data-list=demos]').isVisible(),false)}
async function browse(suffix=''){await page.goto(base+'/browse'+suffix,{waitUntil:'networkidle'});await page.locator('#browse-new').waitFor({state:'visible'})}
async function config(value,status=200){await page.unroute('**/features.json');await page.route('**/features.json',route=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)}))}
try{
  assert.equal(features.showDemoFeature,false);
  await browse();await hidden();assert.equal(demoListRequests,0);
  console.log('PASS actual default configuration hides demo creation and category without loading demos');

  await page.evaluate(()=>localStorage.setItem('shaderlibrary-browse-list','demos'));
  await browse();await hidden();assert.equal(await page.locator('#library-title').textContent(),'My Shaders');assert.equal(demoListRequests,0);
  await browse('?list=demos');await hidden();assert.equal(await page.locator('#library-title').textContent(),'My Shaders');assert.equal(demoListRequests,0);
  console.log('PASS stored demo selection and explicit demo-list query fall back to My Shaders');

  const response=await context.request.post(base+'/api/demos',{data:{title:'Disposable demo feature regression'}});
  assert.equal(response.status(),201,await response.text());
  const demo=(await response.json()).demo;ids.add(demo.id);
  assert.match(demo.shortId,/^[a-z0-9]{5}$/);
  for(const id of [demo.id,demo.shortId]){const loaded=await context.request.get(base+'/api/demos/'+id);assert(loaded.ok(),await loaded.text());assert.equal((await loaded.json()).demo.id,demo.id)}
  for(const id of [demo.shortId,demo.id]){await page.goto(`${base}/demo/${id}?flag-test=1#direct`,{waitUntil:'networkidle'});await page.locator('#demo-panel').waitFor({state:'visible'});const url=new URL(page.url());assert.equal(url.pathname,'/demo/'+demo.shortId);assert.equal(url.searchParams.get('flag-test'),'1');assert.equal(url.hash,'#direct');}
  console.log('PASS flag-off direct short-ID and UUID routes load, canonicalize, and preserve query/hash');

  await config({...features,showDemoFeature:true});await browse('?list=demos');
  assert(await page.locator('#browse-new-demo').isVisible());assert(await page.locator('#library-tabs [data-list=demos]').isVisible());
  assert(await page.locator(`a[href="/demo/${demo.shortId}"]`).count()>0);
  console.log('PASS flag-on shows demo entry points and browse cards use short URLs');
  let made;
  await page.route('**/api/demos',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const created=await route.fetch();assert.equal(created.status(),201);
    const body=await created.json();made=body.demo;ids.add(made.id);
    await route.fulfill({response:created,body:JSON.stringify(body)});
  });
  await page.locator('#browse-new-demo').click();await page.waitForURL(url=>!!made&&url.pathname==='/demo/'+made.shortId);await page.locator('#demo-panel').waitFor({state:'visible'});
  console.log('PASS enabled creation button opens the new demo by short URL');

  await browse('?picker=flag-test');await hidden();
  console.log('PASS picker continues hiding demo controls with flag enabled');

  const missing={...features};delete missing.showDemoFeature;
  await config(missing);await browse('?list=demos');await hidden();assert.equal(await page.locator('#library-title').textContent(),'My Shaders');
  await config({},503);await browse('?list=demos');await hidden();assert.equal(await page.locator('#library-title').textContent(),'My Shaders');
  console.log('PASS missing flag and failed feature response keep demos hidden');
  assert.deepEqual(errors,[]);
  console.log('PASS no uncaught browser errors');
}finally{
  for(const id of ids){const removed=await context.request.delete(base+'/api/demos/'+id);assert(removed.ok(),await removed.text())}
  await browser.close();
}

