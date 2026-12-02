import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

async function main() {
  const [input, ...extra] = process.argv.slice(2);
  const handle = input?.replace(/^@/, "").toLowerCase();
  if (!handle || extra.length || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(handle)) {
    throw new Error("Usage: pnpm user:allow @handle.example");
  }

  const { slug } = JSON.parse(readFileSync(new URL("../site.config.json", import.meta.url), "utf8"));
  const { accountId } = JSON.parse(readFileSync(new URL("../site.local.json", import.meta.url), "utf8"));
  if (!slug || !accountId) throw new Error("Set slug in site.config.json and accountId in site.local.json.");

  const url = new URL("https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle");
  url.searchParams.set("handle", handle);
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Could not resolve @${handle} (HTTP ${response.status}).`);
  const { did } = await response.json();
  if (typeof did !== "string" || !/^did:(plc|web):[^,\s]+$/.test(did)) {
    throw new Error(`No valid DID returned for @${handle}.`);
  }

  const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId };
  const cf = (...args) => JSON.parse(execFileSync("cf", ["pages", "projects", ...args], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }));
  const key = "ATPROTO_APPROVED_DIDS";
  const current = cf("get", slug).deployment_configs.production.env_vars?.[key];
  if (current && (current.type !== "plain_text" || typeof current.value !== "string")) {
    throw new Error(`Cannot safely append to the existing ${key} setting.`);
  }
  const approved = (current?.value ?? "").split(/[,\s]+/).filter(Boolean);
  if (approved.includes(did)) {
    console.log(`@${handle} is already on the production allow list.`);
    return;
  }

  const value = [...approved, did].join(",");
  const body = { deployment_configs: { production: { env_vars: {
    [key]: { type: "plain_text", value },
  } } } };
  const updated = cf("edit", slug, "--body", JSON.stringify(body));
  if (updated.deployment_configs.production.env_vars?.[key]?.value !== value) {
    throw new Error("Cloudflare did not confirm the requested allow list.");
  }
  console.log(`Added @${handle} to the production allow list. Sign-in is enabled after the next production deployment.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
