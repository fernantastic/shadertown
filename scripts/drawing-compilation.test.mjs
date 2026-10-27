import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleURL = source => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString("base64")}`;
const markersURL = moduleURL(await readFile("src/shaderlibrary/editor/PointMarkers.ts", "utf8"));
const probeURL = moduleURL((await readFile("src/shaderlibrary/editor/PointProbe.ts", "utf8")).replace('"./PointMarkers"', JSON.stringify(markersURL)));
const { PointSampler, instrumentPoints } = await import(probeURL);
const source = expression => `#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() {\n //point(${expression})\n fragColor = vec4(1.);\n}`;

function fixture() {
  const jobs = [];
  const released = [];
  const sampler = new PointSampler({ getParameter: () => 4096 }, text => {
    const job = { source: text, ready: false, cancelled: false, failure: undefined, program: {}, polls: 0 };
    jobs.push(job);
    return {
      poll: () => {
        job.polls++;
        if (job.failure) throw new Error(job.failure);
        return job.ready ? job.program : null;
      },
      cancel: () => { job.cancelled = true; },
    };
  }, program => released.push(program), () => {});
  const sample = text => sampler.sample(text, .5, .5, { width: 800, height: 600 }, false);
  return { sampler, sample, jobs, released };
}

test("marker storage follows actual vertex capacity and keeps output reads constant", () => {
  for (const [annotation, count] of [["//point(vec2(.5))", 1], ["//ray(vec2(.5), vec2(1.))", 2], ["//line(vec2(0.), vec2(.1), vec2(.2), vec2(.3), vec2(.4), vec2(.5), vec2(.6), vec2(.7))", 8]]) {
    const result = instrumentPoints(source("vec2(.5)").replace("//point(vec2(.5))", annotation));
    assert(result.source.includes(`uvec4 rouPointPositions[${count}]`));
    assert(!result.source.includes("rouPointValues[index] :"));
    assert(result.source.includes("rouPointOutput = uvec4(0u)"));
    assert(result.source.includes(`rouPointPositions[${count - 1}]`));
  }
});

test("pending marker compiles preserve the previous program and cancel stale work", () => {
  const { sampler, sample, jobs, released } = fixture();
  assert.equal(sample(source("vec2(.1)")).pending, true);
  jobs[0].ready = true;
  assert.equal(sample(source("vec2(.1)")).pending, false);
  assert.equal(sampler.program, jobs[0].program);
  assert.equal(sample(source("vec2(.2)")).pending, true);
  assert.equal(released.length, 0);
  assert.equal(sample(source("vec2(.3)")).pending, true);
  assert.equal(jobs[1].cancelled, true);
  jobs[1].ready = true;
  jobs[2].ready = true;
  sample(source("vec2(.3)"));
  assert.equal(sampler.program, jobs[2].program);
  assert.deepEqual(released, [jobs[0].program]);
  assert.equal(jobs[1].polls, 1);
});

test("invalid captures retry asynchronously and preserve per-marker diagnostics", () => {
  const { sample, jobs } = fixture();
  const shader = source("unknownPoint");
  sample(shader);
  const line = jobs[0].source.split("\n").findIndex(text => text.includes("rouPointCapture(0,")) + 1;
  jobs[0].failure = `ERROR: 0:${line}: unknownPoint is undeclared`;
  const recovering = sample(shader);
  assert.equal(recovering.pending, true);
  assert.match(recovering.errors[0], /unknownPoint/);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].polls, 0);
  assert.equal(jobs[0].cancelled, true);
  jobs[1].ready = true;
  const recovered = sample(shader);
  assert.equal(recovered.pending, false);
  assert.equal(recovered.error, undefined);
  assert.match(recovered.errors[0], /unknownPoint/);
});

test("removing markers and resetting cancel pending compilations", () => {
  const { sampler, sample, jobs, released } = fixture();
  sample(source("vec2(.1)"));
  jobs[0].ready = true;
  sample(source("vec2(.1)"));
  sample(source("vec2(.2)"));
  const empty = sample(source("vec2(.2)").replace("//point(vec2(.2))", ""));
  assert.equal(jobs[1].cancelled, true);
  assert.equal(empty.pending, false);
  assert.deepEqual(empty.labels, []);
  assert.deepEqual(released, [jobs[0].program]);
  sample(source("vec2(.3)"));
  sampler.reset();
  assert.equal(jobs[2].cancelled, true);
});
