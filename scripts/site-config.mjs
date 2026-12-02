import { existsSync, readFileSync } from "node:fs";

const { slug, title } = JSON.parse(readFileSync(new URL("../site.config.json", import.meta.url), "utf8"));
const localConfig = new URL("../site.local.json", import.meta.url);
const { accountId, databaseId, streamCustomerHost } = existsSync(localConfig)
  ? JSON.parse(readFileSync(localConfig, "utf8"))
  : {};

export const site = {
  slug,
  title,
  accountId,
  databaseId,
  streamCustomerHost,
  databaseName: `${slug}-atproto-db`,
  realtimeWorker: `${slug}-atproto-realtime`,
  showcaseRenderer: `${slug}-showcase-renderer`,
  assetsBucket: `${slug}-assets`,
  exportsBucket: `${slug}-exports`,
  productionOrigin: `https://${slug}.pages.dev`,
  productionOriginAliases: [`https://${slug}.party`, `https://www.${slug}.party`],
  testingOrigin: `https://testing.${slug}.pages.dev`,
};
