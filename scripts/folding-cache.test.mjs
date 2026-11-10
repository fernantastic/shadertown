import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/shaderlibrary/editor/foldingBlocks.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { foldingBlocks, modelFoldingBlocks } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);

function model(source) {
  return {
    source,
    version: 1,
    reads: 0,
    getVersionId() { return this.version; },
    getValue() { this.reads++; return this.source; },
    edit(source) { this.source = source; this.version++; },
  };
}

test("folding consumers reuse a scan until the model changes", () => {
  const text = model("void main() {\n  if (true) {\n    return;\n  }\n}");
  const first = modelFoldingBlocks(text);
  assert.equal(first.length, 2);
  for (let i = 0; i < 100; i++) assert.strictEqual(modelFoldingBlocks(text), first);
  assert.equal(text.reads, 1);
});

test("models with matching version numbers keep independent fold ranges", () => {
  const first = model("void first() {\n return;\n}");
  const second = model("\n\nvoid second() {\n return;\n}");
  assert.equal(modelFoldingBlocks(first)[0].startLine, 1);
  assert.equal(modelFoldingBlocks(second)[0].startLine, 3);
  assert.notStrictEqual(modelFoldingBlocks(first), modelFoldingBlocks(second));
  assert.equal(first.reads, 1);
  assert.equal(second.reads, 1);
});

test("edits, markers, incomplete code and restored text invalidate stale folds", () => {
  const original = "struct Surface { float value; };\nvoid main() {\n  if (true) {\n    float value = 0.25;\n  }\n}";
  const text = model(original);
  const initial = modelFoldingBlocks(text);
  for (const source of [
    original.replace("0.25", "0.375"),
    original + "  /*-*/",
    "\n\n" + original,
    original.slice(0, -1),
    "/* braces { in a comment } */\n" + original,
    "/* multiple\nlines */\nvoid broken() { invalid token; }",
    "",
    original,
  ]) {
    const previous = modelFoldingBlocks(text);
    text.edit(source);
    const current = modelFoldingBlocks(text);
    assert.notStrictEqual(current, previous);
    assert.deepEqual(current, foldingBlocks(source));
    assert.strictEqual(modelFoldingBlocks(text), current);
  }
  assert.deepEqual(modelFoldingBlocks(text), initial);
  assert.equal(text.reads, 9);
});

test("nested headers retain absolute offsets and loop parameters", () => {
  const source = "void outer() {\n  for (int i = 0; i < 3; i++) {\n    if (true) { return; }\n    else { return; }\n  }\n}";
  const blocks = foldingBlocks(source);
  assert.deepEqual(blocks.map(block => source.slice(block.start, block.open).trim()), [
    "void outer()",
    "for (int i = 0; i < 3; i++)",
    "if (true)",
    "else",
  ]);
  assert.equal(blocks[1].parameters, "(int i = 0; i < 3; i++)");
  assert.equal(blocks[1].start, source.indexOf("for"));
  assert.equal(blocks[2].start, source.indexOf("if"));
  assert.equal(blocks[3].start, source.indexOf("else"));
  for (const block of blocks) {
    assert.equal(source[block.open], "{");
    assert.equal(source[block.close], "}");
  }
});

test("adjacent declarations ignore masked braces and keep fold markers", () => {
  const source = "struct Surface { float value; };\n/* masked { } */\nvec3\n shade(vec3 p)\n{\n return p;\n}  /*-*/\nvoid next() { return; }";
  const blocks = foldingBlocks(source);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].end, source.indexOf("};") + 2);
  assert.equal(blocks[1].start, source.indexOf("vec3\n"));
  assert.equal(blocks[1].previewStart, source.indexOf("(vec3 p)"));
  assert.equal(blocks[1].closed, true);
  assert.equal(source.slice(blocks[1].markerStart, blocks[1].markerEnd), "  /*-*/");
  assert.equal(blocks[2].start, source.indexOf("void next"));
  assert.equal(blocks[2].closed, false);
});
