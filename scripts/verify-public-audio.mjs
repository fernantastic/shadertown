import assert from 'node:assert/strict';
import { chromium, request } from 'playwright';

const baseURL = process.env.BASE_URL ?? 'http://127.0.0.1:8788';
assert(['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname));
const source = process.env.AUDIO_FIXTURE_URL ?? 'https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3';
const fixtureVariant = (key) => {
  const url = new URL(source);
  url.searchParams.set('fixture', key);
  return url.href;
};
const sketchSource = fixtureVariant('sketch');
const unrelated = fixtureVariant('other');
const credentials = { username: process.env.TEST_USERNAME, password: process.env.TEST_PASSWORD };
assert(credentials.username && credentials.password, 'Set TEST_USERNAME and TEST_PASSWORD for the local D1 test user.');

const editor = await request.newContext({ baseURL });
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
  await post('/api/auth/login', credentials);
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
  assert.equal((await guest.head('/api/audio-source?id=short')).status(), 400);
  const head = (client, path) => get(client, path, { method: 'HEAD' });
  assert.match((await head(editor, proxy(unrelated))).headers()['content-type'], /^audio\//);
  assert.match((await head(guest, proxy(sketchSource, sketchScope))).headers()['content-type'], /^audio\//);
  assert.match((await head(guest, proxy(sketchSource, demoScope))).headers()['content-type'], /^audio\//);
  const range = await get(guest, proxy(source, demoScope), { headers: { Range: 'bytes=0-31' } });
  assert.equal(range.status(), 206);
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
  await get(editor, `/api/demos/${demo.id}/public-link`, { method: 'DELETE' });
  assert.equal((await guest.head(proxy(source, demoScope))).status(), 401);
  console.log('Local signed-out demo played proxied audio. Saved sketch and demo audio, Range, auth, and link revocation passed.');
} finally {
  await browser.close();
  try {
    for (const path of fixtures) await get(editor, path, { method: 'DELETE' });
  } finally {
    await guest.dispose();
    await editor.dispose();
  }
}
