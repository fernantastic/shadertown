import "@fernantastic/shaderlibrary";

const shaderLib = document.querySelector("shader-library");
if (!shaderLib) {
  throw new Error("Missing <shader-library> element");
}
await shaderLib.init();
