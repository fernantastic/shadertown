import { once } from "node:events";
import { site } from "./site-config.mjs";

const origin = new URL(process.argv[2] ?? site.productionOrigin);
const session = process.env.SHADERTOWN_SESSION_TOKEN;
if (!/^[a-f0-9]{64}$/.test(session ?? "") || origin.username || origin.password
  || (origin.protocol !== "https:" && !(origin.protocol === "http:" && origin.hostname === "127.0.0.1"))) {
  throw new Error("Provide an HTTPS Shadertown origin (or local 127.0.0.1) and SHADERTOWN_SESSION_TOKEN.");
}

async function emit(value) {
  if (!process.stdout.write(JSON.stringify(value) + "\n")) await once(process.stdout, "drain");
}

let space;
let revision;
let cursor;
let count = 0;
do {
  const url = new URL("/api/admin/spaces/export", origin);
  if (cursor) {
    url.searchParams.set("cursor", cursor);
    url.searchParams.set("revision", revision);
  }
  const response = await fetch(url, {
    headers: { Cookie: `${site.slug}_session=${session}` },
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Export failed (${response.status})`);
  if (!space) {
    ({ space, revision } = result);
    await emit({ format: "shadertown-space-v1", space, origin: origin.origin, revision });
  }
  if (result.origin !== origin.origin || result.space !== space || result.revision !== revision || (cursor && result.cursor === cursor)) {
    throw new Error("The workspace changed or pagination stalled during export");
  }
  for (const row of result.rows) {
    await emit(row);
    count += 1;
  }
  cursor = result.cursor;
} while (cursor);

await emit({ count });
