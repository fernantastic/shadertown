import assert from 'node:assert/strict';
import { chromium, request } from 'playwright';
import { readFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const baseURL = 'http://127.0.0.1:3002';
const output = 'playwright/.auth/demo-scrollbar';
await mkdir(output, { recursive: true });
const api = await request.newContext({ baseURL });
const credentials = JSON.parse((await readFile('playwright/.auth/demo-local-user.json', 'utf8')).replace(/^\uFEFF/, ''));
assert.equal((await api.post('/api/auth/login', { data: credentials })).status(), 200);
const response = await api.post('/api/demos', { data: { title: 'Scrollbar visual check' } });
assert.equal(response.status(), 201);
const { demo } = await response.json();
const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
try {
  const items = Array.from({ length: 3 }, () => ({ id: randomUUID(), sketchId: null, duration: 10, keyframes: Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`Uniforms / value_${i}`, [{ id: randomUUID(), time: 0, value: 0, interpolation: 'linear' }]])) }));
  assert.equal((await api.patch(`/api/demos/${demo.id}`, { data: { items } })).status(), 200);
  const context = await browser.newContext({ storageState: await api.storageState(), viewport: { width: 1600, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${baseURL}/demo/${demo.shortId}`);
  await page.locator('.demo-status').filter({ hasText: 'Buffered' }).waitFor();
  await page.locator('#loading-overlay').waitFor({ state: 'hidden' });
  const ruler = await page.locator('.demo-ruler-scroll').boundingBox();
  await page.mouse.move(ruler.x + ruler.width / 2, ruler.y + 10);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(400);
  for (const position of ['top', 'bottom', 'top-again']) {
    await page.locator('.demo-content').evaluate((element, position) => { element.scrollTop = position === 'bottom' ? element.scrollHeight : 0; }, position);
    await page.screenshot({ path: `${output}/${process.env.PHASE ?? 'after'}-${position}.png` });
    const geometry = await page.evaluate(() => {
      const content = document.querySelector('.demo-content');
      const lane = document.querySelector('.demo-timeline-scroll');
      const scrollbar = document.querySelector('.demo-horizontal-scroll') ?? lane;
      const box = scrollbar.getBoundingClientRect();
      const visibleBottom = content.getBoundingClientRect().bottom;
      return { overflow: scrollbar.scrollWidth > scrollbar.clientWidth, bottom: box.bottom, visibleBottom, height: scrollbar.offsetHeight - scrollbar.clientHeight, verticalOverflow: content.scrollHeight > content.clientHeight };
    });
    console.log(position, geometry);
    assert.ok(geometry.overflow && geometry.verticalOverflow);
    assert.ok(geometry.bottom <= geometry.visibleBottom + 22, 'horizontal scrollbar must stay visible below tracks');
    assert.ok(geometry.height > 0, 'native scrollbar must have visible height');
  }
  await page.locator('.demo-horizontal-scroll').evaluate(element => { element.scrollLeft = 200; });
  await page.waitForFunction(() => document.querySelector('.demo-timeline-scroll').scrollLeft === document.querySelector('.demo-horizontal-scroll').scrollLeft && document.querySelector('.demo-ruler-scroll').scrollLeft === document.querySelector('.demo-horizontal-scroll').scrollLeft);
  console.log('PASS horizontal scrollbar stays visible and synchronized');
} finally {
  await browser.close();
  await api.delete(`/api/demos/${demo.id}`);
  await api.dispose();
}

