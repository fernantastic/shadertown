import assert from 'node:assert/strict';
import { chromium, request } from 'playwright';
import { localOrigin } from './fixtures/atproto-session.mjs';

const baseURL = localOrigin(process.env.BASE_URL ?? 'http://127.0.0.1:8788');
const source = process.env.AUDIO_FIXTURE_URL ?? 'https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3';
const fixtureVariant = (key) => {
  const url = new URL(source);
  url.searchParams.set('fixture', key);
  return url.href;
};
const sketchSource = fixtureVariant('sketch');
const unrelated = fixtureVariant('other');
const storageState = process.env.STORAGE_STATE ?? 'playwright/.auth/local-state.json';
const editor = await request.newContext({ baseURL, storageState });
const guest = await request.newContext({ baseURL });
const get = async (client, path, options = {}) => {
  const response = await client.fetch(path, options);
  assert(response.ok(), path + ' ' + response.status() + ' ' + await response.text().catch(() => ''));
  return response;
};
const post = (path, data = {}) => get(editor, path, { method: 'POST', data }).then(res => res.json());
const proxy = (media, scope = {}) => '/api/audio-source?' + new URLSearchParams({ url: media, ...scope });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
const fixtures = [];
try {
  await get(editor, '/api/auth/me');
  const audio = { source, volume: 0.6, loop: false, bpm: 120, bpm_samples_delay: 0 };
  const { sketch } = await post('/api/sketches', {
    title: 'Public audio fixture', isDraft: false,
    shader: 'uniform sampler2D u_audio_test;\nvoid main(){fragColor=vec4(texture(u_audio_test,vUV).rgb,1.0);}',
    tweaks: { baseline: { sketch: { Uniforms: { u_audio_test: { ...audio, source: sketchSource } } } }, variations: {} },
  });
  fixtures.push(`/api/sketches/${sketch.id}`);
  const { demo } = await post('/api/demos', {
    title: 'Public demo audio fixture', audio, items: [{ id: 'test-clip', sketchId: sketch.id, duration: 6 }],
  });
  fixtures.unshift(`/api/demos/${demo.id}`);
  const link = async (type, record) => (await post(`/api/${type}/${record.id}/public-link`)).publicLink;
  const sketchPath = await link('sketches', sketch);
  const demoPath = await link('demos', demo);
  const token = path => new URL(path, baseURL).searchParams.get('public');
  const demoScope = { demo: token(demoPath) };
  const sketchScope = { sketch: token(sketchPath) };
  for (const path of [proxy(source), proxy(unrelated, demoScope), proxy(unrelated, sketchScope), proxy(source, { demo: 'bad-token' }), proxy(sketchSource, { ...demoScope, ...sketchScope })]) {
    assert.equal((await guest.head(path)).status(), 401, path);
  }
  assert.equal((await guest.head('/api/audio-source?id=fixtureDriveId')).status(), 401);
  assert.equal((await guest.head('/api/audio-source?id=fixtureDriveId&demo=' + demoScope.demo)).status(), 401);
  assert.equal((await editor.head('/api/audio-source?id=short')).status(), 400);
  const head = (client, path) => get(client, path, { method: 'HEAD' });
  assert.match((await head(editor, proxy(unrelated))).headers()['content-type'], /^audio\//);
  assert.match((await head(guest, proxy(sketchSource, sketchScope))).headers()['content-type'], /^audio\//);
  assert.match((await head(guest, proxy(sketchSource, demoScope))).headers()['content-type'], /^audio\//);
  const range = await get(guest, proxy(source, demoScope), { headers: { Range: 'bytes=0-31' } });
  assert.equal(range.status(), 206);
  assert.match(range.headers()['content-range'], /^bytes 0-31\//);
  assert.equal((await range.body()).length, 32);
  const context = await browser.newContext({ baseURL });
  const mediaOrigin = new URL(source).origin;
  await context.route(url => url.origin === mediaOrigin, route => route.abort());
  const page = await context.newPage();
  const requested = page.waitForResponse(res => {
    const url = new URL(res.url());
    return url.pathname === '/api/audio-source' && url.searchParams.get('demo') === demoScope.demo
      && url.searchParams.get('url') === source && res.ok();
  });
  await page.goto(demoPath + '&kiosk');
  await requested;
  const start = page.getByText('Click to start demo', { exact: true });
  if (await start.isVisible()) await start.click();
  await page.waitForFunction(() => Number(document.querySelector('#timecontrols-seek')?.value) > 0.1);
  const sketchAudio = page.waitForResponse(res => {
    const url = new URL(res.url());
    return url.pathname === '/api/audio-source' && url.searchParams.get('sketch') === sketchScope.sketch
      && url.searchParams.get('url') === sketchSource && res.ok();
  });
  await page.goto(sketchPath + '&kiosk');
  await sketchAudio;
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
  await get(editor, `/api/sketches/${sketch.id}/thumbnail`, { method: 'PUT', data: { dataUrl: 'data:image/png;base64,' + pixel } });
  await get(editor, `/api/demos/${demo.id}/thumbnail`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, data: Buffer.from(pixel, 'base64') });
  await get(editor, `/api/demos/${demo.id}/public-link`, { method: 'DELETE' });
  assert.equal((await guest.head(proxy(source, demoScope))).status(), 401);
  demoScope.demo = token(await link('demos', demo));
  const publicSketch = `/api/public/${sketchScope.sketch}`;
  const publicDemo = `/api/public-demos/${demoScope.demo}`;
  const dependency = `${publicDemo}/sketches/${sketch.id}`;
  for (const path of [publicSketch, publicDemo, dependency]) {
    await get(guest, path);
    await get(guest, path + '/thumbnail');
  }
  await get(editor, `/api/sketches/${sketch.id}`, { method: 'DELETE' });
  fixtures.pop();
  for (const path of [publicSketch, dependency]) {
    assert.equal((await guest.get(path)).status(), 404, path);
    assert.equal((await guest.get(path + '/thumbnail')).status(), 404, path);
  }
  assert.equal((await guest.head(proxy(sketchSource, demoScope))).status(), 401);
  assert.equal((await guest.head(proxy(sketchSource, sketchScope))).status(), 401);
  await get(guest, publicDemo);
  await get(editor, `/api/demos/${demo.id}`, { method: 'DELETE' });
  fixtures.shift();
  assert.equal((await guest.get(publicDemo)).status(), 404);
  assert.equal((await guest.get(publicDemo + '/thumbnail')).status(), 404);
  assert.equal((await guest.head(proxy(source, demoScope))).status(), 401);
  console.log('Public audio, byte ranges, link revocation, and deleted shares passed.');
} finally {
  await browser.close();
  try {
    for (const path of fixtures) await get(editor, path, { method: 'DELETE' });
  } finally {
    await guest.dispose();
    await editor.dispose();
  }
}
