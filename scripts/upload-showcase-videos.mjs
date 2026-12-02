import { site } from "./site-config.mjs";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

const [argument, ...extra] = process.argv.slice(2);
if (!argument || extra.length) {
  console.error("Usage: pnpm upload:showcase-videos <video-folder>");
  process.exit(1);
}

let folder = argument;
if (argument === "--prompt") {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  folder = await new Promise(resolveAnswer => {
    terminal.once("close", () => resolveAnswer(""));
    terminal.question("Video folder path (Enter to cancel): ", answer => resolveAnswer(answer.trim()));
  });
  terminal.close();
  if (!folder) process.exit(0);
}

const source = folder.startsWith("~/") ? resolve(homedir(), folder.slice(2)) : resolve(folder);
if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`Video folder not found: ${source}`);
  process.exit(1);
}

const result = spawnSync("rclone", [
  "copy", source, `r2:${site.exportsBucket}/showcase/`,
  "--max-depth", "1",
  "--include", "*.mp4",
  "--include", "*.webm",
  "--ignore-existing",
  "--transfers", "4",
  "--progress",
], { stdio: "inherit" });

if (result.error) {
  console.error(result.error.code === "ENOENT" ? "rclone was not found on PATH." : result.error.message);
}
process.exitCode = result.status ?? 1;
