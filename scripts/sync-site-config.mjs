import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { site } from "./site-config.mjs";

const check = process.argv.includes("--check");
if (site.streamCustomerHost && (!site.accountId || !/^customer-[a-z0-9]+\.cloudflarestream\.com$/i.test(site.streamCustomerHost))) {
  throw new Error("Set accountId and a customer-<code>.cloudflarestream.com hostname in site.local.json to enable Stream.");
}
const streamVars = site.streamCustomerHost ? {
  STREAM_ACCOUNT_ID: site.accountId,
  STREAM_CUSTOMER_HOST: site.streamCustomerHost,
} : {};
const configs = [
  ["wrangler.jsonc", site.slug],
  ["wrangler.remote-dev.jsonc", `${site.slug}-local-remote-dev`],
  ["realtime/wrangler.jsonc", site.realtimeWorker],
  ["showcase-renderer/wrangler.jsonc", site.showcaseRenderer],
];

function sync(path, update, template = path) {
  const url = new URL(`../${path}`, import.meta.url);
  const original = existsSync(url) ? readFileSync(url, "utf8") : null;
  const config = JSON.parse(readFileSync(new URL(`../${template}`, import.meta.url), "utf8"));
  update(config);
  const updated = `${JSON.stringify(config, null, 2)}\n`;
  if (updated === original) return;
  if (check) {
    console.error(`${path} is out of sync. Run pnpm site:sync.`);
    process.exitCode = 1;
    return;
  }
  writeFileSync(url, updated);
}

for (const [path, name] of configs) {
  sync(path, (config) => {
    config.name = name;
    if (site.accountId && path !== "wrangler.jsonc") config.account_id = site.accountId;
    for (const binding of config.d1_databases) {
      binding.database_name = site.databaseName;
      binding.database_id = site.databaseId || "00000000-0000-0000-0000-000000000000";
    }
    for (const binding of config.durable_objects?.bindings ?? []) {
      if (Object.hasOwn(binding, "script_name")) binding.script_name = site.realtimeWorker;
    }
    for (const bucket of config.r2_buckets ?? []) {
      if (bucket.binding === "TEXTURES") bucket.bucket_name = site.assetsBucket;
      if (bucket.binding === "VIDEO_EXPORTS") bucket.bucket_name = site.exportsBucket;
    }
    if (path === "showcase-renderer/wrangler.jsonc") {
      Object.assign(config.vars, streamVars, { APP_ORIGIN: site.productionOrigin });
    }
    if (path === "wrangler.jsonc") {
      Object.assign(config.vars, streamVars, {
        ATPROTO_ORIGIN: site.productionOrigin,
        ATPROTO_PDS_ORIGIN: `https://pds.${site.slug}.party`,
        ATPROTO_ORIGIN_ALIASES: site.productionOriginAliases.join(","),
      });
      Object.assign(config.env.preview, {
        vars: { ...config.env.preview.vars, ATPROTO_ORIGIN: site.testingOrigin },
        durable_objects: config.durable_objects,
        d1_databases: config.d1_databases,
        r2_buckets: config.r2_buckets,
      });
    }
  }, path.replace(/\.jsonc$/, ".example.jsonc"));
}

sync("package.json", (config) => {
  config.name = site.slug;
});

sync("showcase-renderer/package.json", (config) => {
  config.name = site.showcaseRenderer;
});

sync("showcase-renderer/package-lock.json", (config) => {
  config.name = site.showcaseRenderer;
  config.packages[""].name = site.showcaseRenderer;
});

sync("public/manifest.webmanifest", (config) => {
  config.name = `${site.title} — sketches`;
});

sync("src/projects/site/project.json", (config) => {
  config.label = site.title;
});
