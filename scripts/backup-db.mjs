import { site } from "./site-config.mjs";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const databaseName = site.databaseName;
const backupDirectory = process.env.BACKUP_DIR || path.resolve(process.cwd(), "..", "backups");
const timestamp = new Date().toISOString().replace("T", "_").replace(/:/g, "-").replace(/\.\d{3}Z$/, "Z");
const outputPath = path.join(backupDirectory, `${databaseName}_${timestamp}.sql`);
const wranglerArguments = ["exec", "wrangler", "d1", "export", databaseName, "--remote", "--skip-confirmation", `--output=${outputPath}`];

mkdirSync(backupDirectory, { recursive: true });
if (process.platform === "win32") {
  execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `pnpm ${wranglerArguments.join(" ")}`], { stdio: "inherit" });
} else {
  execFileSync("pnpm", wranglerArguments, { stdio: "inherit" });
}
console.log(`Backup created: ${outputPath}`);
