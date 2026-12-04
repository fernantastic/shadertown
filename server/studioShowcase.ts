import { studioProfile } from "./studioClassroom";
import type { SpaceRef } from "@atproto/lex-space";
import { studioSketchPrefix } from "../src/studioIds";
import { defaultShowcaseSettings, validShowcaseAspect, validShowcaseDuration, validShowcaseQuality, type PublicShowcase, type ShowcaseCatalogItem, type ShowcaseConfig } from "../src/showcaseConfig";
import { validMoment } from "./showcaseConfig";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { listStudioDemos, snapshotStudioDemo } from "./studioDemos";
import { publicationPath, publishedToken, publishStudioSnapshot, revokeStudioSnapshot, studioSnapshot, type PublicationEnv, type PublicationSnapshot } from "./studioPublications";
import { studioDemo, studioShowcaseConfig, studioSketch } from "./studioSchema";
import { listStudioSketches, parseTarget, snapshotStudioShader, studioRecordUri, targetFromUri, encodeTarget, type Target } from "./studioSketches";
import { isMissingRecord, pageThrough, spaceClient, studioDetails, studioWriters, StudioError, type StudioActor } from "./studioSpaces";

const emptyConfig = (): ShowcaseConfig => ({ version: 0, moments: [], queue: [], settings: { ...defaultShowcaseSettings } });

async function readConfig(actor: StudioActor, ref: SpaceRef): Promise<ShowcaseConfig> {
  const client = spaceClient(actor, ref);
  try {
    const { body } = await client.getRecord(studioShowcaseConfig, "self", { repo: ref.spaceDid });
    const data = body.value as unknown as ShowcaseConfig & { $type: string };
    if (data.$type !== studioShowcaseConfig || !Number.isSafeInteger(data.version) || !Array.isArray(data.moments) ||
        !Array.isArray(data.queue) || !data.settings) throw new StudioError("Invalid Showcase configuration");
    const queue = data.queue.map(entry => entry.kind === "moment" || !entry.id.startsWith("at:space/") ? entry : {
      ...entry, id: encodeTarget(targetFromUri(ref, entry.id, entry.kind === "demo" ? studioDemo : studioSketch)),
    });
    return { version: data.version, moments: data.moments, queue, settings: data.settings };
  } catch (error) {
    if (isMissingRecord(error)) return emptyConfig();
    throw error;
  }
}

async function catalog(actor: StudioActor, ref: SpaceRef) {
  const [writers, { demos }] = await Promise.all([
    pageThrough(async cursor => {
      const page = await studioWriters(actor, ref, cursor ?? null);
      return { items: page.writers, cursor: page.cursor };
    }),
    listStudioDemos(actor, ref),
  ]);
  const items: ShowcaseCatalogItem[] = demos.map(demo => ({
    ...demo, kind: "demo", sourceSketchTitle: null,
    playbackDuration: Math.max(5, demo.items.reduce((duration, item) => duration + (item.duration ?? demo.defaultDuration), 0)),
  }));
  for (const repo of new Set([actor.did, ref.spaceDid, ...writers]) as Set<Target["repo"]>) {
    const sketches = await pageThrough(async cursor => {
      const page = await listStudioSketches(actor, ref, repo, cursor ?? null);
      return { items: page.sketches, cursor: page.cursor };
    });
    for (const sketch of sketches) items.push({ ...sketch, kind: "sketch", playbackDuration: null });
  }
  // Implied publication consent applies only to content authored by the publisher.
  return items.filter(item => (item.owned || item.visibility !== "private") && item.editableBy !== "everyone").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function validateConfig(body: Partial<ShowcaseConfig>, ref: SpaceRef) {
  if (!Number.isSafeInteger(body.version) || !Array.isArray(body.moments) || body.moments.length > 100 || !body.moments.every(validMoment) ||
      !Array.isArray(body.queue) || body.queue.length > 200 ||
      !validShowcaseDuration(body.settings?.itemDuration) || !validShowcaseDuration(body.settings?.momentDuration) ||
      typeof body.settings?.playDemoVideo !== "boolean") {
    throw new StudioError("Invalid Showcase configuration");
  }
  const moments = body.moments.map(({ id, title, label, description, minimumPieces }) =>
    ({ id, title: title.trim(), label: label?.trim() ?? "", description, minimumPieces: minimumPieces ?? 0 }));
  const ids = new Set(moments.map(moment => moment.id));
  const keys = new Set<string>();
  const queue = body.queue.map(entry => {
    if (!entry || typeof entry.id !== "string") throw new StudioError("Invalid Showcase entry");
    const key = `${entry.kind}/${entry.id}`;
    if (keys.has(key)) throw new StudioError("Duplicate Showcase entry");
    keys.add(key);
    if (entry.kind === "moment" && ids.has(entry.id)) return { kind: entry.kind, id: entry.id };
    if ((entry.kind !== "sketch" && entry.kind !== "demo") || !entry.id.startsWith(studioSketchPrefix) ||
        parseTarget(entry.id).ref.toString() !== ref.toString() ||
        entry.aspect !== undefined && !validShowcaseAspect(entry.aspect) ||
        entry.quality !== undefined && !validShowcaseQuality(entry.quality)) throw new StudioError("Invalid Showcase entry");
    return { kind: entry.kind, id: entry.id, ...(entry.skipped ? { skipped: true } : {}),
      ...(entry.aspect !== undefined ? { aspect: entry.aspect } : {}), ...(entry.quality !== undefined ? { quality: entry.quality } : {}) };
  });
  const config = { version: body.version! + 1, moments, queue, settings: {
    itemDuration: body.settings.itemDuration, momentDuration: body.settings.momentDuration, playDemoVideo: body.settings.playDemoVideo,
  } };
  if (JSON.stringify(config).length > 100_000 || ids.size !== moments.length) throw new StudioError("Invalid Showcase configuration");
  return config;
}

async function saveConfig(actor: StudioActor, ref: SpaceRef, input: Partial<ShowcaseConfig>) {
  const current = await readConfig(actor, ref);
  if (input.version !== current.version) throw new StudioError("The Showcase changed. Reopen it before saving again.", 409);
  const validated = validateConfig(input, ref);
  const next = { $type: studioShowcaseConfig, ...validated,
    queue: validated.queue.map(entry => entry.kind === "moment" ? entry : {
      ...entry, id: studioRecordUri(parseTarget(entry.id), entry.kind === "demo" ? studioDemo : studioSketch),
    }),
  };
  // The deterministic revision key makes conflicting saves fail atomically with the pointer update.
  try {
    await spaceRequest(actor.session, "com.atproto.space.applyWrites", { json: {
      space: ref.toString(), repo: actor.did, writes: [
        { $type: "com.atproto.space.applyWrites#create", collection: studioShowcaseConfig, rkey: `version.${next.version}`, value: next },
        { $type: current.version ? "com.atproto.space.applyWrites#update" : "com.atproto.space.applyWrites#create",
          collection: studioShowcaseConfig, rkey: "self", value: next },
      ],
    } });
  } catch (error) {
    if (error instanceof SpaceRequestError && error.code === "RecordAlreadyExists") throw new StudioError("The Showcase changed. Reopen it before saving again.", 409);
    throw error;
  }
  return { version: next.version };
}

async function release(actor: StudioActor, ref: SpaceRef, origin: string, token: string, env: PublicationEnv): Promise<PublicationSnapshot> {
  const [config, items] = await Promise.all([readConfig(actor, ref), catalog(actor, ref)]);
  const eligible = new Set(items.map(item => `${item.kind}/${item.id}`));
  const showcase: PublicShowcase = { settings: config.settings, groups: [] };
  const children: NonNullable<PublicationSnapshot["children"]> = [];
  let group: PublicShowcase["groups"][number] = { moment: null, items: [] };
  showcase.groups.push(group);
  let snapshotSize = 0;
  for (const entry of config.queue) {
    if (entry.kind === "moment") {
      group = { moment: config.moments.find(moment => moment.id === entry.id) ?? null, items: [] };
      showcase.groups.push(group);
      continue;
    }
    if (entry.skipped) continue;
    const target = parseTarget(entry.id);
    if (!eligible.has(`${entry.kind}/${entry.id}`) || target.ref.toString() !== ref.toString()) throw new StudioError("A queued item is no longer available for the Showcase", 403);
    const itemToken = `${token}.${children.length}`;
    const snapshot = entry.kind === "demo" ? await snapshotStudioDemo(actor, entry.id, origin, itemToken, { showcase: true, db: env.DB })
      : await snapshotStudioShader(actor, entry.id, origin, itemToken, env.DB);
    snapshotSize += JSON.stringify(snapshot).length;
    if (snapshotSize > 48_000_000) throw new StudioError("The Showcase exceeds the publication size limit", 413);
    children.push({ kind: entry.kind, subject: entry.id, snapshot });
    const item = (snapshot.demo ?? snapshot.sketch)!;
    const author = await studioProfile(actor, ref, target.repo);
    group.items.push({
      kind: entry.kind, id: entry.id, shortId: entry.id, publicToken: itemToken, title: item.title,
      ownerName: author.displayName, ownerUsername: author.username, sectionId: author.sectionId, sectionName: author.sectionName,
      thumbnailUrl: item.thumbnailUrl, note: item.note, aspect: entry.aspect, quality: entry.quality,
    });
  }
  return { title: (await studioDetails(actor, ref)).title, showcase, children };
}

async function queueVideos(env: PublicationEnv, token: string) {
  const published = await studioSnapshot(env, token, "showcase");
  if (!published?.showcase) return;
  for (const item of published.showcase.groups.flatMap(group => group.items)) {
    if (item.kind !== "demo" || !item.publicToken) continue;
    const child = await studioSnapshot(env, item.publicToken, "demo");
    if (!child?.demo?.revisionId) continue;
    await env.DB.prepare(`INSERT INTO studio_showcase_jobs (item_token, publication_token, demo_id, revision, aspect, quality)
      SELECT ?, token, ?, ?, ?, ? FROM studio_publications WHERE token = ? ON CONFLICT(item_token) DO NOTHING`)
      .bind(item.publicToken, item.id, child.demo.revisionId, item.aspect == null ? null : String(item.aspect), item.quality ?? null, token).run();
  }
}

async function manageJobs(request: Request, env: PublicationEnv, token: string | null) {
  if (request.method === "GET") {
    const published = token && await studioSnapshot(env, token, "showcase");
    const items = published ? published.showcase?.groups.flatMap(group => group.items) ?? [] : [];
    const { results } = await env.DB.prepare(`SELECT demo_id, item_token, revision, object_key, paused, error,
      COALESCE(expires > unixepoch(), 0) AS running FROM studio_showcase_jobs
      WHERE publication_token=? ORDER BY running DESC, priority DESC, item_token`).bind(token).all<{
      demo_id: string; item_token: string; revision: string; object_key: string | null; paused: number; error: string | null; running: number;
    }>();
    const queue = results.map(row => {
      const version = Number(row.revision.split(".").at(-1)) || 1;
      const title = items.find(item => item.publicToken === row.item_token)?.title ?? "Demo";
      return { id: row.demo_id, title, version, published: row.object_key ? version : null,
        hasVideo: Boolean(row.object_key), paused: Boolean(row.paused), running: Boolean(row.running), encoding: false,
        ready: Boolean(row.object_key), error: row.error,
        videoUrl: row.object_key ? `/api/public-showcase/video/${row.item_token}` : null };
    });
    const runner = await env.DB.prepare("SELECT last_seen > unixepoch() - 180 AS active FROM studio_showcase_runner_state WHERE id=1")
      .first<number>("active");
    return { queue, demos: queue, runnerActive: Boolean(runner) };
  }
  if (request.method !== "POST") throw new StudioError("Method not allowed", 405);
  if (!token) throw new StudioError("Publish the Showcase before managing video jobs", 409);
  const input = await request.json<{ id?: string; ids?: string[]; action?: string }>();
  const action = input.action;
  if (!action || !["retry-failed", "resume-paused", "reexport-all", "reexport-selected", "pause", "retry", "promote", "reencode"].includes(action)) {
    throw new StudioError("Choose a video queue action");
  }
  const ids = action === "reexport-selected" ? input.ids : input.id ? [input.id] : undefined;
  if (action === "reexport-selected" && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string")) ||
      ["pause", "retry", "promote", "reencode"].includes(action) && !input.id) throw new StudioError("Choose a demo");
  let where = "publication_token = ?";
  if (ids) where += " AND demo_id IN (SELECT value FROM json_each(?))";
  if (action === "retry-failed") where += " AND error IS NOT NULL AND paused = 0";
  if (action === "resume-paused") where += " AND paused = 1";
  const reexport = action.startsWith("reexport-") || action === "reencode";
  const mutation = reexport
    ? "paused=0, error=NULL, priority=?, lease=NULL, expires=NULL, object_key=NULL"
    : "paused=?, error=NULL, priority=?";
  const statement = env.DB.prepare(`UPDATE studio_showcase_jobs SET ${mutation} WHERE ${where}`);
  const priority = Date.now();
  await statement.bind(...(reexport ? [priority] : [Number(action === "pause"), priority]), token,
    ...(ids ? [JSON.stringify(ids)] : [])).run();
  return { ok: true };
}

export async function studioShowcaseRoute(request: Request, actor: StudioActor, ref: SpaceRef, env: PublicationEnv, route: string) {
  if (actor.did !== ref.spaceDid && !(route === "public-link" && request.method === "GET")) {
    throw new StudioError("Only the Space owner can configure its Showcase", 403);
  }
  const space = ref.toString();
  const url = new URL(request.url);
  await studioDetails(actor, ref);
  if (route === "exports") return manageJobs(request, env, await publishedToken(env, "showcase", space));
  if (route === "config" && request.method === "GET") {
    const [config, items] = await Promise.all([readConfig(actor, ref), catalog(actor, ref)]);
    return { ...config, catalog: items };
  }
  if (route === "config" && request.method === "PUT") return saveConfig(actor, ref, await request.json<Partial<ShowcaseConfig>>());
  if (route === "public-link" && request.method === "DELETE") {
    await revokeStudioSnapshot(env, "showcase", space, actor.did);
    return { ok: true };
  }
  if ((route === "public-link" || route === "video-check") && request.method === "GET" || route === "public-link" && request.method === "POST") {
    const token = request.method === "POST" ? await publishStudioSnapshot(env, "showcase", space, actor.did, token => release(actor, ref, url.origin, token, env))
      : await publishedToken(env, "showcase", space);
    if (route === "video-check") {
      const row = token && await env.DB.prepare("SELECT object_key, error FROM studio_showcase_jobs WHERE publication_token = ? AND demo_id = ?")
        .bind(token, url.searchParams.get("demo")).first<{ object_key: string | null; error: string | null }>();
      return { status: row && row.object_key ? "ready" : row && row.error ? "invalid" : "missing" };
    }
    if (token && request.method === "POST") await queueVideos(env, token);
    return { publicLink: token ? publicationPath("showcase", space, token) : null };
  }
  throw new StudioError("Not found", 404);
}
