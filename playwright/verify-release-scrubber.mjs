import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const base = 'http://127.0.0.1:8790';
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
const context = await browser.newContext({ storageState: 'playwright/.auth/point-circle-local.json', viewport: { width: 1600, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const shader = `void main() {
 vec2 uv = gl_FragCoord.xy / u_resolution;
 float other = 0.23;
 float amount = 0.37;
 vec2 ro = vec2(0.5);
 //point(ro)
 //ray(ro, vec2(0.3, 0.2))
 for(int i = 0; i < 10; i ++ ) {
   vec2 pp = ro + vec2(float(i) * 0.02, 0.1);
   //line(ro, pp)
   //circle-and-point(pp) -0.1
 }
 fragColor = vec4(uv * amount, other, 1.0);
}`;
let id;
try {
 const created = await context.request.post(`${base}/api/sketches`, { data: { title: 'Disposable release scrubber verification', shader, tweaks: { main: '', baseline: { aspect: 1.5 }, variations: {} } } });
 assert(created.ok(), await created.text());
 id = (await created.json()).sketch.id;
 await page.goto(`${base}/sketch/${id}`, { waitUntil: 'networkidle' });
 if (await page.locator('#code-editor-button').isVisible()) await page.locator('#code-editor-button').click();
 await page.getByRole('button', { name: 'Debug', exact: true }).click();
 await page.getByRole('button', { name: 'shader.frag', exact: true }).click();
 await page.waitForTimeout(900);
 await page.evaluate(() => {
   const c = window.__hatchi.canvas;
   window.__release = { compiles: [], frames: [] };
   const original = c.createProgramAsync;
   c.createProgramAsync = function(...args) { window.__release.compiles.push(performance.now()); return original.apply(this, args); };
   const frame = () => { window.__release.frames.push({ at: performance.now(), markers: document.querySelectorAll('.point-probe-pinned:not([hidden])').length }); requestAnimationFrame(frame); };
   requestAnimationFrame(frame);
 });
 const find = async text => {
   await page.locator('#code-search-button').click();
   await page.locator('#code-search-input').fill(text);
   await page.locator('#code-search-input').press('Enter');
   await page.locator('#code-search-close').click();
   return page.locator('.view-line').filter({ hasText: text }).first();
 };
 const clean = async () => {
   await page.waitForTimeout(450);
   assert.equal(await page.locator('.compile-error').count(), 0, await page.locator('#code-status').textContent());
   assert(!/error|failed/i.test(await page.locator('#code-status').textContent()));
   assert.deepEqual(errors, []);
 };
 let line = await find('i < 10');
 await line.getByText('10', { exact: true }).click();
 await page.keyboard.press('ArrowRight');
 await page.locator('.code-scrubber').waitFor({ state: 'visible', timeout: 3000 });
 await clean();
 assert(await page.evaluate(() => window.__hatchi.canvas.resolvedSource.includes('int(floor(u_scrub_preview + 0.5))')));
 await page.locator('.code-scrubber-field').first().fill('6');
 await clean();
 await page.locator('.code-scrubber-close').click();
 await clean();
 assert((await find('i < 6')).isVisible());
 for (const [name, value] of [['amount', '0.37'], ['other', '0.23']]) {
   line = page.locator('.view-line').filter({ hasText: `float ${name}` }).first();
   await line.getByText(value, { exact: true }).click();
   await page.locator('.code-scrubber').waitFor({ state: 'visible' });
   if (name === 'amount') await clean();
 }
 const slider = page.locator('.code-scrubber-slider').first();
 const rect = await slider.boundingBox();
 await slider.evaluate(node => node.dataset.identity = 'original');
 await page.mouse.move(rect.x + rect.width * 0.4, rect.y + rect.height / 2);
 await page.mouse.down();
 await page.mouse.move(rect.x + rect.width * 0.7, rect.y + rect.height / 2, { steps: 12 });
 await page.waitForTimeout(150);
 assert.equal(await slider.getAttribute('data-identity'), 'original');
 const beforeRelease = await page.evaluate(() => window.__release.compiles.length);
 await page.mouse.up();
 await clean();
 const afterRelease = await page.evaluate(() => window.__release.compiles.length);
 assert(afterRelease > beforeRelease, 'Release schedules compilation');
 await page.locator('.code-scrubber-close').click();
 await clean();
 assert.equal(await page.evaluate(() => window.__release.compiles.length), afterRelease, 'Closing does not compile');
 assert(await page.locator('ellipse.point-probe-negative').count() > 0, 'Negative circles use dashed class');
 const counts = await page.evaluate(() => window.__release.frames.map(f => f.markers));
 assert(!counts.includes(0), 'Markers never disappear');
 console.log(JSON.stringify({ passed: true, integerLoopPreview: true, editedLoopBound: 6, switchAndDrag: true, closeCompiles: 0, negativeCircles: true, errors }));
} finally {
 if (id) assert((await context.request.delete(`${base}/api/sketches/${id}`)).ok());
 await browser.close();
}
