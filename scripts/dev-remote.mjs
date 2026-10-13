import { spawn } from "node:child_process";

const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run this script through pnpm");
const executable = pnpm.toLowerCase().endsWith(".exe") ? pnpm : process.execPath;
const prefix = executable === pnpm ? [] : [pnpm];
const commands = ["dev:frontend", "dev:remote-backend"];
const children = commands.map((command) => spawn(executable, [...prefix, "run", command], {
  env: process.env,
  stdio: "inherit",
}));
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exitCode = code;
}

for (const child of children) {
  child.on("error", () => stop(1));
  child.on("exit", (code) => {
    if (!stopping && code !== 0) stop(code ?? 1);
  });
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
