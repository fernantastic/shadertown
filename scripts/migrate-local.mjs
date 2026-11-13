import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localPersistence } from "./local-dev-settings.mjs";

const args = [fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)), "d1", "migrations", "apply", "restofus-f26", "--local"];
if (localPersistence) args.push("--persist-to", localPersistence);
const result = spawnSync(process.execPath, args, { stdio: "inherit", windowsHide: true });
process.exit(result.status ?? 1);
