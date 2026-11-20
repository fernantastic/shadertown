import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import gifenc from 'gifenc';

export async function verifyExportMedia({ context, page, base, sketches, make, bulk, exportedUrl, output }) {
  const gif = gifenc.GIFEncoder();
  for (const index of [0, 1]) gif.writeFrame(new Uint8Array(32 * 32).fill(index), 32, 32, { palette: [[255, 0, 0], [0, 0, 255]], delay: 300, repeat: 0 });
  gif.finish();
  const gifBytes = Buffer.from(gif.bytes());
  const recorderPage = await context.newPage();
  await recorderPage.goto(base);
  const videoBytes = Buffer.from(await recorderPage.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(20);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 500000 });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => recorder.onstop = resolve);
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 32, 32);
    recorder.start();
    for (const color of ['red', 'blue', 'red', 'blue']) {
      ctx.fillStyle = color; ctx.fillRect(0, 0, 32, 32);
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  }));
  await recorderPage.close();
  await writeFile(join(output, 'fixture-animation.gif'), gifBytes);
  await writeFile(join(output, 'fixture-video.webm'), videoBytes);
  const mediaRequests = [];
  await context.route('**/export-media-fixture.*', route => {
    const video = new URL(route.request().url()).pathname.endsWith('.webm');
    mediaRequests.push(route.request().url());
    const bytes=video?videoBytes:gifBytes,range=route.request().headers().range?.match(/bytes=(\d+)-(\d*)/),start=range?Number(range[1]):0,end=range?.[2]?Math.min(Number(range[2]),bytes.length-1):bytes.length-1;
    return route.fulfill({ status:range?206:200,contentType: video ? 'video/webm' : 'image/gif', body:bytes.subarray(start,end+1), headers: { 'access-control-allow-origin': '*','accept-ranges':'bytes',...(range?{'content-range':`bytes ${start}-${end}/${bytes.length}`}:{}) } });
  });
  const shader = `uniform sampler2D u_gif;\nuniform sampler2D u_video;\nvoid main(){fragColor=vUV.x<0.5?texture(u_gif,vec2(vUV.x*2.0,vUV.y)):texture(u_video,vec2((vUV.x-0.5)*2.0,vUV.y));}`;
  sketches.splice(0, sketches.length, make('export-media', 'Animated URL sources', shader, { main: '', baseline: { aspect: 2, sketch: { Uniforms: { u_gif: `${base}/export-media-fixture.gif`, u_video: `${base}/export-media-fixture.webm` } } } }));
  await page.goto(`${base}/browse?list=my`);
  const archive = await bulk('#library-export-all', 'media');
  const mediaPage = await context.newPage();
  const errors = [], warnings = [];
  mediaPage.on('pageerror', error => errors.push(error.message));
  mediaPage.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
  await mediaPage.addInitScript(() => {
    const create=document.createElement.bind(document);document.createElement=(tag,...args)=>{const element=create(tag,...args);if(tag==="video")window.testVideo=element;return element;};
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, options) {
      const gl = original.call(this, type, type === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options);
      if (type === 'webgl2') window.__mediaGL = gl;
      return gl;
    };
  });
  await mediaPage.goto(exportedUrl(join(archive.dir, 'shaders/Animated-URL-sources-export-media/index.html')));
  const samples = await mediaPage.evaluate(async () => {
    const samples = [], start = performance.now();
    while (performance.now() - start < 3600) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const gl = window.__mediaGL;
      if (!gl) continue;
      const pixels = [0.25, 0.75].map(x => {
        const pixel = new Uint8Array(4);
        gl.readPixels(Math.floor(gl.drawingBufferWidth * x), Math.floor(gl.drawingBufferHeight / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return [...pixel];
      });
      samples.push({ ms: Math.round(performance.now() - start), gif: pixels[0], video: pixels[1], error: gl.getError() });
    }
    return samples;
  });
  const color = pixel => pixel[0] > 200 && pixel[2] < 40 ? 'red' : pixel[2] > 200 && pixel[0] < 40 ? 'blue' : 'other';
  const results = {};
  for (const name of ['gif', 'video']) {
    const transitions = [];
    for (const sample of samples) {
      const value = color(sample[name]);
      if (value !== 'other' && value !== transitions.at(-1)?.color) transitions.push({ ms: sample.ms, color: value });
    }
    results[name] = { transitions, passed: transitions.length >= 5 && transitions.some(entry => entry.color === 'red') && transitions.some(entry => entry.color === 'blue') };
  }
  for(const [time,expected] of [[0.15,'red'],[0.45,'blue']]) {
    await mediaPage.locator('#timecontrols-seek').evaluate((input,time)=>{input.value=String(time);input.dispatchEvent(new Event('input',{bubbles:true}));},time);
    await mediaPage.waitForTimeout(250);
    const pixels=await mediaPage.evaluate(()=>[0.25,0.75].map(x=>{const gl=window.__mediaGL,pixel=new Uint8Array(4);gl.readPixels(Math.floor(gl.drawingBufferWidth*x),Math.floor(gl.drawingBufferHeight/2),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);return [...pixel]}));
    assert(pixels.every(pixel=>color(pixel)===expected),`Paused GIF/video seek at ${time}: ${JSON.stringify(pixels)} ${JSON.stringify(await mediaPage.evaluate(()=>{const v=window.testVideo;return {time:v.currentTime,duration:v.duration,seeking:v.seeking,ready:v.readyState,seekable:Array.from({length:v.seekable.length},(_,i)=>[v.seekable.start(i),v.seekable.end(i)])}}))}`);
    await mediaPage.waitForTimeout(180);
    assert.equal(Number(await mediaPage.locator('#timecontrols-seek').inputValue()),time);
  }
  console.log('exported GIF/video textures follow paused master-clock seeks');
  await mediaPage.screenshot({ path: join(output, 'animated-url-player.png') });
  const report = { results, errors, warnings, mediaRequests, samples };
  await writeFile(join(output, 'animated-url-results.json'), JSON.stringify(report, null, 2));
  await mediaPage.close();
  console.log('URL media animation results:', JSON.stringify(results));
  assert.deepEqual(errors, []);
  assert(samples.every(sample => sample.error === 0), 'WebGL error during animated URL playback');
  assert(results.video.passed, 'Exported URL video must render alternating frames and loop');
  assert(results.gif.passed, 'Exported URL GIF must render alternating frames and loop');
}
