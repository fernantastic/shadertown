import { site } from "../scripts/site-config.mjs";
import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
await mkdir('playwright/point-circle-target',{recursive:true});
const browser=await chromium.launch();
const context=await browser.newContext({storageState:'playwright/.auth/state.json',viewport:{width:1440,height:1000}});
const remotePage=await context.newPage();
await remotePage.goto(`${site.testingOrigin}/browse`,{waitUntil:'domcontentloaded'});
console.log('REMOTE',remotePage.url());
const cookies=await context.cookies(site.testingOrigin);
await context.addCookies(cookies.map(({name,value,expires,httpOnly,sameSite})=>({name,value,expires,httpOnly,sameSite,secure:false,url:'http://localhost:3001'})));
const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
try {
 await page.goto('http://localhost:3001/sketch/qrjdj',{waitUntil:'networkidle'});
 console.log('URL',page.url());
 if(new URL(page.url()).pathname.startsWith('/login'))throw Error('Existing remote session did not authenticate');
 await page.locator('#canvas').waitFor();
 await page.waitForTimeout(1500);
 const button=page.locator('#code-editor-button');if(await button.isVisible())await button.click();
 console.log('INITIAL',await page.evaluate(()=>({body:document.body.innerText.slice(0,12000),canvasKeys:Object.keys(window.__hatchi?.canvas??{}),points:window.__hatchi?.canvas?.samplePoints(.5,.5,false)?.points})));
 await page.screenshot({path:'playwright/point-circle-target/initial.png'});
 await writeFile('playwright/point-circle-target/session.json',JSON.stringify(await context.storageState()));
}finally{console.log('ERRORS',errors);await browser.close();}
