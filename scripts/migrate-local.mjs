import { site } from "./site-config.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localPersistence } from "./local-dev-settings.mjs";

const remote = process.argv.includes("--remote");
const args = [fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)), "d1", "migrations", "apply", site.databaseName, remote ? "--remote" : "--local"];
if (!remote && localPersistence) args.push("--persist-to", localPersistence);
const result = spawnSync(process.execPath, args, { stdio: "inherit", windowsHide: true });
process.exit(result.status ?? 1);
