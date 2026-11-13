import { existsSync, readFileSync } from "node:fs";

const file = new URL("../.wrangler/local-dev.json", import.meta.url);
const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
export const localPersistence = process.env.WRANGLER_PERSIST_TO ?? settings.persistenceDirectory;
