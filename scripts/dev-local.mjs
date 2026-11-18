import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { localPersistence } from "./local-dev-settings.mjs";

const backendPort = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(Number(process.env.DEV_BACKEND_PORT ?? 0), "127.0.0.1", () => {
    const port = server.address().port;
    server.close(error => error ? reject(error) : resolve(port));
  });
});
const target = `http://127.0.0.1:${backendPort}`;
const children = [];
let stopping = false;
let frontendStarted = false;
let readyOutput = "";
const args = [fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)), "pages", "dev", "dist", "--port", String(backendPort)];
if (localPersistence) args.push("--persist-to", localPersistence);
const backend = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
children.push(backend);
const timeout = setTimeout(() => stop(1), 45000);

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timeout);
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exitCode = code;
}

function watch(child) {
  child.on("error", error => { console.error(error.message); stop(1); });
  child.on("exit", code => { if (!stopping) stop(code ?? 1); });
}

function output(chunk, stream) {
  stream.write(chunk);
  readyOutput = (readyOutput + chunk.toString()).slice(-4000);
  if (frontendStarted || !new RegExp(`Ready on https?://(?:127\\.0\\.0\\.1|localhost):${backendPort}(?:\\s|$)`).test(readyOutput)) return;
  frontendStarted = true;
  clearTimeout(timeout);
  console.log(`Local frontend API target: ${target}`);
  const frontend = spawn(process.execPath, [fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)), "--host", "127.0.0.1", "--port", process.env.DEV_FRONTEND_PORT ?? "3002", "--strictPort"], {
    env: { ...process.env, DEV_API_TARGET: target }, stdio: "inherit", windowsHide: true,
  });
  children.push(frontend);
  watch(frontend);
}

backend.stdout.on("data", chunk => output(chunk, process.stdout));
backend.stderr.on("data", chunk => output(chunk, process.stderr));
watch(backend);
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
