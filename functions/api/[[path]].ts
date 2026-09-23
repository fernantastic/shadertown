interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace;
}

interface AppUser {
  id: string;
  username: string;
  displayName: string;
  role: "student" | "admin";
  sectionId: string | null;
  sectionName: string | null;
  className: string;
}

interface SketchRow {
  id: string;
  owner_id: string;
  section_id: string | null;
  title: string;
  visibility: "private" | "class" | "professor";
  editable_by: "only_me" | "everyone";
  is_draft: number;
  class: string;
  current_revision_id: string;
  saved_revision_id: string;
  saved_at: string;
  source_sketch_id: string | null;
  public_slug: string | null;
  source_title?: string | null;
  source_type?: "online" | "bundled" | null;
  created_at: string;
  updated_at: string;
  note: string;
  category: string;
  owner_name?: string;
  section_name?: string | null;
  room_id?: string | null;
  room_archived_at?: string | null;
  purpose: "party" | null;
}

interface ProvenanceRow {
  ancestor_id: string;
  depth: number;
  source_type: "online" | "bundled";
  title: string;
  owner_name: string;
  source_created_at: string | null;
  forked_at: string;
}

const encoder = new TextEncoder();
const sessionCookie = "restofus_session";
const partyShaderSource = `void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);

    vec3 col = vec3(0.);

    col.r = uv.x;
    col.g = uv.y;

    fragColor = vec4(col, 1.0);
}
`;

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json(data, { status, headers });
}

function error(message: string, status = 400, headers?: HeadersInit): Response {
  return json({ error: message }, status, headers);
}

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array {
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

async function sha256(value: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

async function passwordHash(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(salt), iterations: 100000 },
    key,
    256,
  );
  return hex(bits);
}

async function consumeLoginBucket(
  env: Env,
  key: string,
  limit: number,
  now: Date,
): Promise<number | null> {
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - 10 * 60_000).toISOString();
  const blockedUntil = new Date(now.getTime() + 15 * 60_000).toISOString();
  const row = await env.DB.prepare(
    `INSERT INTO login_rate_limits (bucket_key, attempts, window_started, blocked_until, updated_at)
     VALUES (?, 1, ?, NULL, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET
       attempts = CASE WHEN login_rate_limits.window_started <= ? THEN 1 ELSE login_rate_limits.attempts + 1 END,
       window_started = CASE WHEN login_rate_limits.window_started <= ? THEN excluded.window_started ELSE login_rate_limits.window_started END,
       blocked_until = CASE
         WHEN login_rate_limits.blocked_until > excluded.updated_at THEN login_rate_limits.blocked_until
         WHEN (CASE WHEN login_rate_limits.window_started <= ? THEN 1 ELSE login_rate_limits.attempts + 1 END) > ? THEN ?
         ELSE NULL
       END,
       updated_at = excluded.updated_at
     RETURNING blocked_until`,
  ).bind(key, nowIso, nowIso, windowStart, windowStart, windowStart, limit, blockedUntil).first<{ blocked_until: string | null }>();
  if (!row?.blocked_until) return null;
  return Math.max(1, Math.ceil((new Date(row.blocked_until).getTime() - now.getTime()) / 1000));
}

function cookieValue(request: Request, name: string): string | null {
  const cookies = request.headers.get("Cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function authCookie(token: string, request: Request, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function currentUser(request: Request, env: Env): Promise<AppUser | null> {
  const token = cookieValue(request, sessionCookie);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.role, u.section_id, u.class, s.name AS section_name
     FROM sessions x
     JOIN users u ON u.id = x.user_id
     LEFT JOIN sections s ON s.id = u.section_id
     WHERE x.token_hash = ? AND x.expires_at > ?`,
  ).bind(await sha256(token), new Date().toISOString()).first<Record<string, string | null>>();
  if (!row) return null;
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role as AppUser["role"],
    sectionId: row.section_id,
    sectionName: row.section_name,
    className: String(row.class ?? ""),
  };
}

function publicUser(user: AppUser): Omit<AppUser, "id"> {
  return {
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    sectionId: user.sectionId,
    sectionName: user.sectionName,
    className: user.className,
  };
}

function roomActive(sketch: SketchRow): boolean {
  return !!sketch.room_id && !sketch.room_archived_at;
}

function canRead(user: AppUser, sketch: SketchRow): boolean {
  if (user.role === "admin" || sketch.owner_id === user.id) return true;
  if (user.role === "student" && sketch.purpose === "party") return true;
  if (sketch.visibility === "professor") return true;
  return sketch.visibility === "class" && sketch.section_id === user.sectionId;
}

function canEditContent(user: AppUser, sketch: SketchRow): boolean {
  return sketch.owner_id === user.id || (sketch.editable_by === "everyone" && canRead(user, sketch));
}

function canManage(user: AppUser, sketch: SketchRow): boolean {
  return user.role === "admin" || sketch.owner_id === user.id;
}

async function sketchById(env: Env, id: string): Promise<SketchRow | null> {
  return env.DB.prepare(
    `SELECT k.*, u.display_name AS owner_name, s.name AS section_name,
            p.title AS source_title, p.source_type,
            r.id AS room_id, r.archived_at AS room_archived_at
     FROM sketches k
     JOIN users u ON u.id = k.owner_id
     LEFT JOIN sections s ON s.id = k.section_id
     LEFT JOIN multiuser_rooms r ON r.sketch_id = k.id
     LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
     WHERE k.id = ?`,
  ).bind(id).first<SketchRow>();
}

function sketchSummary(user: AppUser, row: SketchRow): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    visibility: row.visibility,
    className: row.class,
    editableBy: row.editable_by,
    purpose: row.purpose,
    owned: row.owner_id === user.id,
    isDraft: row.is_draft === 1,
    ownerName: row.owner_name,
    sectionId: row.section_id,
    sectionName: row.section_name,
    sourceSketchId: row.source_sketch_id,
    sourceSketchTitle: row.source_title ?? null,
    sourceSketchType: row.source_type ?? null,
    savedRevisionId: row.saved_revision_id,
    savedAt: row.saved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    note: row.note,
    category: row.category,
    editable: canEditContent(user, row),
    manageable: canManage(user, row),
    publicLink: canManage(user, row) && row.public_slug
      ? `/sketch/${encodeURIComponent(row.id)}?public=${encodeURIComponent(row.public_slug)}`
      : null,
    room: roomActive(row) ? {
      id: row.room_id,
    } : null,
    thumbnailUrl: `/api/sketches/${row.id}/thumbnail?v=${encodeURIComponent(row.saved_at)}`,
  };
}

async function requestBody(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.includes("application/json")) throw new Error("Expected JSON");
  return request.json<Record<string, unknown>>();
}

function packageFields(body: Record<string, unknown>): { shader: string; tweaks: string } {
  const shader = typeof body.shader === "string" ? body.shader : "";
  const tweaksValue = body.tweaks;
  const tweaks = typeof tweaksValue === "string" ? tweaksValue : JSON.stringify(tweaksValue ?? {});
  if (!shader || shader.length > 500000) throw new Error("Invalid shader.frag");
  if (tweaks.length > 1000000) throw new Error("Invalid tweaks.json");
  JSON.parse(tweaks);
  return { shader, tweaks };
}

async function addRevision(
  env: Env,
  user: AppUser,
  sketch: SketchRow,
  body: Record<string, unknown>,
): Promise<{ id: string; unchanged: boolean }> {
  const current = await env.DB.prepare(
    "SELECT shader_frag, tweaks_json, content_hash FROM sketch_revisions WHERE id = ?",
  ).bind(sketch.current_revision_id).first<Record<string, string>>();
  if (!current) throw new Error("Current revision is missing");
  const kind = body.kind === "manual" ? "manual" : body.kind === "autosave" ? "autosave" : null;
  const action = typeof body.action === "string" ? body.action : kind === "manual" ? "save" : "autosave";
  if (!kind || !((kind === "manual" && ["save", "restore", "collaboration_snapshot"].includes(action)) ||
    (kind === "autosave" && ["autosave", "collaboration_snapshot"].includes(action)))) {
    throw new Error("Invalid revision action");
  }
  const trigger = body.trigger === undefined ? null : String(body.trigger);
  if (trigger && !["compile", "tweak_change", "periodic", "collaboration_periodic"].includes(trigger)) {
    throw new Error("Invalid revision trigger");
  }
  const sourceRevisionId = typeof body.sourceRevisionId === "string" ? body.sourceRevisionId : null;
  if (sourceRevisionId) {
    const source = await env.DB.prepare("SELECT id FROM sketch_revisions WHERE id = ? AND sketch_id = ?")
      .bind(sourceRevisionId, sketch.id).first();
    if (!source) throw new Error("Source revision not found");
  }
  const base = kind === "manual"
    ? await env.DB.prepare("SELECT shader_frag, tweaks_json FROM sketch_revisions WHERE id = ?")
      .bind(sketch.saved_revision_id).first<Record<string, string>>()
    : current;
  if (!base) throw new Error("Saved revision is missing");
  const shader = typeof body.shader === "string" ? body.shader : base.shader_frag;
  const tweaksValue = body.tweaks;
  const tweaks = tweaksValue === undefined
    ? base.tweaks_json
    : typeof tweaksValue === "string"
      ? tweaksValue
      : JSON.stringify(tweaksValue);
  if (!shader || shader.length > 500000) throw new Error("Invalid shader.frag");
  if (tweaks.length > 1000000) throw new Error("Invalid tweaks.json");
  JSON.parse(tweaks);
  const contentHash = await sha256(`${shader}\u0000${tweaks}`);
  if (kind === "autosave" && contentHash === current.content_hash) {
    return { id: sketch.current_revision_id, unchanged: true };
  }
  const revisionId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
       `INSERT INTO sketch_revisions
       (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, source_revision_id, trigger, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(revisionId, sketch.id, shader, tweaks, contentHash, kind, action, sourceRevisionId, trigger, user.id, now),
    env.DB.prepare(
      kind === "manual"
        ? "UPDATE sketches SET current_revision_id = ?, saved_revision_id = ?, saved_at = ?, updated_at = ?, is_draft = 0 WHERE id = ?"
        : "UPDATE sketches SET current_revision_id = ?, updated_at = ? WHERE id = ?",
    ).bind(...(kind === "manual" ? [revisionId, revisionId, now, now, sketch.id] : [revisionId, now, sketch.id])),
    ...(kind === "autosave" ? [env.DB.prepare(
      `DELETE FROM sketch_revisions WHERE id IN (
         SELECT id FROM sketch_revisions WHERE sketch_id = ? AND kind = 'autosave'
         ORDER BY created_at DESC LIMIT -1 OFFSET 200
       )`,
    ).bind(sketch.id)] : []),
  ]);
  return { id: revisionId, unchanged: false };
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const body = await requestBody(request);
  const username = String(body.username ?? "").trim();
  const password = String(body.password ?? "");
  const now = new Date();
  const clientAddress = request.headers.get("CF-Connecting-IP") ?? "local";
  const normalizedUsername = username.toLowerCase();
  const credentialBucket = await sha256(`credential\u0000${clientAddress}\u0000${normalizedUsername}`);
  const accountBucket = await sha256(`account\u0000${normalizedUsername}`);
  const bucketChecks = [
    consumeLoginBucket(env, credentialBucket, 8, now),
    consumeLoginBucket(env, accountBucket, 20, now),
  ];
  if (clientAddress !== "local") {
    bucketChecks.push(consumeLoginBucket(env, await sha256(`address\u0000${clientAddress}`), 120, now));
  }
  const retryAfter = Math.max(...(await Promise.all(bucketChecks)).map((value) => value ?? 0));
  if (retryAfter > 0) return error("Too many login attempts. Try again later.", 429, { "Retry-After": String(retryAfter) });
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.password_salt, u.password_hash,
            u.role, u.section_id, u.class, s.name AS section_name
     FROM users u LEFT JOIN sections s ON s.id = u.section_id
     WHERE u.username = ? COLLATE NOCASE`,
  ).bind(username).first<Record<string, string | null>>();
  const supplied = row ? await passwordHash(password, String(row.password_salt)) : await passwordHash(password, "00000000000000000000000000000000");
  if (!row || !constantTimeEqual(supplied, String(row.password_hash))) return error("Invalid username or password", 401);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expires = new Date(now.getTime() + 14 * 86400000);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now.toISOString()),
    env.DB.prepare("DELETE FROM login_rate_limits WHERE bucket_key = ?").bind(credentialBucket),
    env.DB.prepare("DELETE FROM login_rate_limits WHERE bucket_key = ?").bind(accountBucket),
    env.DB.prepare("DELETE FROM login_rate_limits WHERE updated_at < ?").bind(new Date(now.getTime() - 86400000).toISOString()),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), row.id, expires.toISOString(), now.toISOString()),
  ]);
  const user: AppUser = {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role as AppUser["role"],
    sectionId: row.section_id,
    sectionName: row.section_name,
    className: String(row.class ?? ""),
  };
  return json({ user: publicUser(user) }, 200, { "Set-Cookie": authCookie(token, request, 14 * 86400) });
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const token = cookieValue(request, sessionCookie);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "Set-Cookie": authCookie("", request, 0) });
}

async function listSketches(request: Request, env: Env, user: AppUser): Promise<Response> {
  const list = new URL(request.url).searchParams.get("list") ?? "my";
  let where = "k.owner_id = ?";
  let args: unknown[] = [user.id];
  if (list === "class") {
    where = user.role === "admin"
      ? "k.visibility = 'class' AND k.editable_by != 'everyone'"
      : "k.visibility = 'class' AND k.editable_by != 'everyone' AND k.section_id = ?";
    args = user.role === "admin" ? [] : [user.sectionId];
  } else if (list === "professor") {
    where = "k.visibility = 'professor' AND k.editable_by != 'everyone'";
    args = [];
  } else if (list === "all") {
    if (user.role !== "admin") return error("Forbidden", 403);
    where = "1 = 1";
    args = [];
  } else if (list !== "my") {
    return error("Unknown sketch list");
  }
  const result = await env.DB.prepare(
    `SELECT k.*, u.display_name AS owner_name, s.name AS section_name,
            p.title AS source_title, p.source_type
     FROM sketches k
     JOIN users u ON u.id = k.owner_id
     LEFT JOIN sections s ON s.id = k.section_id
     LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
     WHERE ${where}
     ORDER BY k.saved_at DESC, k.created_at DESC`,
  ).bind(...args).all<SketchRow>();
  return json({ sketches: result.results.map((row) => sketchSummary(user, row)) });
}

async function createSketch(request: Request, env: Env, user: AppUser): Promise<Response> {
  const body = await requestBody(request);
  const { shader, tweaks } = packageFields(body);
  const requestedId = typeof body.id === "string" ? body.id : "";
  const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedId)
    ? requestedId
    : crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const title = String(body.title ?? "Untitled Sketch").trim().slice(0, 120) || "Untitled Sketch";
  const contentHash = await sha256(`${shader}\u0000${tweaks}`);
  const action = body.action === "fork" ? "fork" : body.action === "save_as" ? "save_as" : "create";
  const sourceRevisionId = typeof body.sourceRevisionId === "string" ? body.sourceRevisionId : null;
  const sourceSketchId = typeof body.sourceSketchId === "string" ? body.sourceSketchId.slice(0, 128) : null;
  const requestedSourceType = body.sourceType === "bundled" ? "bundled" : "online";
  if (sourceRevisionId && (!sourceSketchId || requestedSourceType !== "online")) return error("Invalid source revision");
  const editableBy = body.editableBy === "everyone" ? "everyone" : "only_me";
  const visibility = body.visibility === "class" || body.visibility === "professor" ? body.visibility : "private";
  const note = body.note === undefined ? "" : String(body.note).slice(0, 4000);
  const category = body.category === undefined ? "" : String(body.category).trim().slice(0, 120);
  if (category && !await env.DB.prepare("SELECT name FROM category_order WHERE name = ?").bind(category).first()) return error("Category not found");
  let sectionId = user.sectionId;
  let className = user.className;
  if (user.role === "admin") {
    if (body.className !== undefined) {
      className = String(body.className).trim().slice(0, 80);
      if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
    }
    if (body.sectionId !== undefined) {
      sectionId = body.sectionId === null ? null : String(body.sectionId);
      if (sectionId && !await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(sectionId).first()) return error("Section not found");
    }
  }
  if (editableBy === "everyone" && visibility === "private") return error("Anyone-editable shaders must be visible to others");
  if (visibility === "professor" && user.role !== "admin") return error("Only an admin can publish to Professor Sketches", 403);
  if (visibility === "class" && !sectionId) return error("This sketch is not assigned to a section");
  let source: SketchRow | null = null;
  let inheritedProvenance: ProvenanceRow[] = [];
  if (sourceSketchId && requestedSourceType === "online") {
    source = await sketchById(env, sourceSketchId);
    if (!source || !canRead(user, source)) return error("Source sketch not found", 404);
    if (sourceRevisionId) {
      const sourceRevision = await env.DB.prepare("SELECT id FROM sketch_revisions WHERE id = ? AND sketch_id = ?")
        .bind(sourceRevisionId, source.id).first();
      if (!sourceRevision) return error("Source revision not found", 404);
    }
    const lineage = await env.DB.prepare(
      `SELECT ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at
       FROM sketch_provenance WHERE sketch_id = ? ORDER BY depth`,
    ).bind(source.id).all<ProvenanceRow>();
    inheritedProvenance = lineage.results;
  }
  const statements = [
    env.DB.prepare(
      `INSERT INTO sketches
       (id, owner_id, section_id, class, title, note, category, visibility, editable_by, is_draft, current_revision_id, saved_revision_id, saved_at, source_sketch_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, sectionId, className, title, note, category, visibility, editableBy, revisionId, revisionId, now, sourceSketchId, now, now),
    env.DB.prepare(
      `INSERT INTO sketch_revisions
       (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, source_revision_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'create', ?, ?, ?, ?)`,
    ).bind(revisionId, id, shader, tweaks, contentHash, action, sourceRevisionId, user.id, now),
  ];
  if (body.isDraft === false) {
    statements.push(env.DB.prepare("UPDATE sketches SET is_draft = 0 WHERE id = ?").bind(id));
  }
  if (sourceSketchId) {
    const bundledTitle = String(body.sourceTitle ?? sourceSketchId).trim().slice(0, 120) || sourceSketchId;
    const bundledOwner = String(body.sourceOwnerName ?? "Bundled sketch").trim().slice(0, 120) || "Bundled sketch";
    const bundledCreatedAt = typeof body.sourceCreatedAt === "string" ? body.sourceCreatedAt.slice(0, 40) : null;
    statements.push(
      env.DB.prepare(
        `INSERT INTO sketch_provenance
         (sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        sourceSketchId,
        source ? "online" : "bundled",
        source?.title ?? bundledTitle,
        source?.owner_name ?? bundledOwner,
        source?.created_at ?? bundledCreatedAt,
        now,
      ),
      ...inheritedProvenance.map((ancestor) => env.DB.prepare(
        `INSERT INTO sketch_provenance
         (sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        ancestor.ancestor_id,
        ancestor.depth + 1,
        ancestor.source_type,
        ancestor.title,
        ancestor.owner_name,
        ancestor.source_created_at,
        ancestor.forked_at,
      )),
    );
  }
  if (editableBy === "everyone") {
    statements.push(env.DB.prepare(
      "INSERT INTO multiuser_rooms (id, sketch_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, id, user.id, now, now));
  }
  await env.DB.batch(statements);
  const sketch = await sketchById(env, id);
  return json({ sketch: sketchSummary(user, sketch!) }, 201);
}

async function getSketch(env: Env, user: AppUser, id: string, revisionId?: string): Promise<Response> {
  const sketch = await sketchById(env, id);
  if (!sketch || !canRead(user, sketch)) return error("Sketch not found", 404);
  const requestedRevision = revisionId ?? sketch.saved_revision_id;
  const revision = await env.DB.prepare(
    `SELECT id, shader_frag, tweaks_json, kind, created_at
     FROM sketch_revisions WHERE id = ? AND sketch_id = ?`,
  ).bind(requestedRevision, id).first<Record<string, string>>();
  if (!revision) return error("Revision not found", 404);
  const provenance = await env.DB.prepare(
    `SELECT ancestor_id AS ancestorId, depth, source_type AS sourceType, title, owner_name AS ownerName,
            source_created_at AS sourceCreatedAt, forked_at AS forkedAt
     FROM sketch_provenance WHERE sketch_id = ? ORDER BY depth`,
  ).bind(id).all();
  return json({
    sketch: {
      ...sketchSummary(user, sketch),
      provenance: provenance.results,
      shader: revision.shader_frag,
      tweaks: JSON.parse(revision.tweaks_json),
      revisionId: revision.id,
      revisionKind: revision.kind,
      revisionCreatedAt: revision.created_at,
      historical: revision.id !== sketch.saved_revision_id,
    },
  });
}

async function getPublicSketch(env: Env, slug: string): Promise<Response> {
  const publicRow = await env.DB.prepare("SELECT id FROM sketches WHERE public_slug = ?").bind(slug).first<{ id: string }>();
  if (!publicRow) return error("Sketch not found", 404);
  const sketch = await sketchById(env, publicRow.id);
  if (!sketch) return error("Sketch not found", 404);
  const revision = await env.DB.prepare(
    `SELECT id, shader_frag, tweaks_json, kind, created_at
     FROM sketch_revisions WHERE id = ? AND sketch_id = ?`,
  ).bind(sketch.saved_revision_id, sketch.id).first<Record<string, string>>();
  if (!revision) return error("Sketch not found", 404);
  const provenance = await env.DB.prepare(
    `SELECT ancestor_id AS ancestorId, depth, source_type AS sourceType, title, owner_name AS ownerName,
            source_created_at AS sourceCreatedAt, forked_at AS forkedAt
     FROM sketch_provenance WHERE sketch_id = ? ORDER BY depth`,
  ).bind(sketch.id).all();
  const viewer: AppUser = {
    id: "",
    username: "",
    displayName: "Guest",
    role: "student",
    sectionId: null,
    sectionName: null,
    className: "",
  };
  return json({
    sketch: {
      ...sketchSummary(viewer, sketch),
      editable: false,
      manageable: false,
      room: null,
      publicLink: null,
      thumbnailUrl: `/api/public/${encodeURIComponent(slug)}/thumbnail`,
      provenance: provenance.results,
      shader: revision.shader_frag,
      tweaks: JSON.parse(revision.tweaks_json),
      revisionId: revision.id,
      revisionKind: revision.kind,
      revisionCreatedAt: revision.created_at,
      historical: false,
    },
  }, 200, { "Cache-Control": "private, no-store" });
}

async function createPublicLink(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  const candidate = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("UPDATE sketches SET public_slug = COALESCE(public_slug, ?), updated_at = ? WHERE id = ?")
    .bind(candidate, new Date().toISOString(), sketch.id).run();
  const row = await env.DB.prepare("SELECT public_slug FROM sketches WHERE id = ?")
    .bind(sketch.id).first<{ public_slug: string }>();
  if (!row?.public_slug) return error("Could not create public link", 500);
  return json({ publicLink: `/sketch/${encodeURIComponent(sketch.id)}?public=${encodeURIComponent(row.public_slug)}` });
}

async function revokePublicLink(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  await env.DB.prepare("UPDATE sketches SET public_slug = NULL, updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), sketch.id).run();
  return json({ ok: true });
}

async function updateSketch(request: Request, env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  const body = await requestBody(request);
  if (sketch.purpose === "party" && (body.editableBy !== undefined || body.visibility !== undefined)) {
    return error("Party shader permissions cannot be changed", 403);
  }
  const title = body.title === undefined ? sketch.title : String(body.title).trim().slice(0, 120);
  const note = body.note === undefined ? sketch.note : String(body.note).slice(0, 4000);
  let category = sketch.category;
  let sectionId = sketch.section_id;
  let className = sketch.class;
  let editableBy = sketch.editable_by;
  if (body.editableBy !== undefined) {
    if (body.editableBy !== "only_me" && body.editableBy !== "everyone") return error("Invalid editable by value");
    editableBy = body.editableBy;
  }
  if (body.category !== undefined) {
    category = String(body.category).trim().slice(0, 120);
    if (category && !await env.DB.prepare("SELECT name FROM category_order WHERE name = ?").bind(category).first()) return error("Category not found");
  }
  if (user.role === "admin") {
    if (body.className !== undefined) {
      className = String(body.className).trim().slice(0, 80);
      if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
    }
    if (body.sectionId !== undefined) {
      const candidate = body.sectionId === null ? null : String(body.sectionId);
      if (candidate) {
        const section = await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(candidate).first();
        if (!section) return error("Section not found");
      }
      sectionId = candidate;
    }
  }
  let visibility = sketch.visibility;
  if (body.visibility !== undefined) {
    if (!["private", "class", "professor"].includes(String(body.visibility))) return error("Invalid visibility");
    visibility = String(body.visibility) as SketchRow["visibility"];
    if (visibility === "class" && user.role !== "admin") sectionId = user.sectionId;
    if (visibility === "professor" && user.role !== "admin") return error("Only an admin can publish to Professor Sketches", 403);
    if (visibility === "class" && !sectionId) return error("This sketch is not assigned to a section");
  }
  if (editableBy === "everyone" && visibility === "private") return error("Anyone-editable shaders must be visible to others");
  const now = new Date().toISOString();
  const updates = [env.DB.prepare("UPDATE sketches SET title = ?, note = ?, category = ?, section_id = ?, class = ?, visibility = ?, editable_by = ?, updated_at = ? WHERE id = ?")
    .bind(title || sketch.title, note, category, sectionId, className, visibility, editableBy, now, sketch.id)];
  if (roomActive(sketch)) {
    updates.push(env.DB.prepare("UPDATE multiuser_rooms SET updated_at = ? WHERE id = ?").bind(now, sketch.room_id));
    if (editableBy === "only_me") {
      const room = env.ROOMS.get(env.ROOMS.idFromName(sketch.room_id!));
      await room.fetch(new Request("https://room.internal/snapshot", {
        method: "POST",
        headers: { "x-room-user-id": user.id, "x-room-user-name": user.displayName, "x-snapshot-kind": "manual" },
      }));
      updates.push(env.DB.prepare("UPDATE multiuser_rooms SET archived_at = ? WHERE id = ?").bind(now, sketch.room_id));
    }
  } else if (editableBy === "everyone") {
    const roomId = sketch.room_id ?? sketch.id;
    updates.push(env.DB.prepare(
      `INSERT INTO multiuser_rooms (id, sketch_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(sketch_id) DO UPDATE SET archived_at = NULL, updated_at = excluded.updated_at`,
    ).bind(roomId, sketch.id, sketch.owner_id, now, now));
  }
  await env.DB.batch(updates);
  return json({ sketch: sketchSummary(user, (await sketchById(env, sketch.id))!) });
}

async function saveThumbnail(request: Request, env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  const body = await requestBody(request);
  const canonicalDataUrl = body.canonicalDataUrl ?? body.dataUrl;
  const match = canonicalDataUrl ? String(canonicalDataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/) : null;
  const revisionMatch = String(body.revisionDataUrl ?? "").match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!match && !revisionMatch) return error("Invalid thumbnail");
  const binary = match ? Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0)) : null;
  if (binary && binary.byteLength > 1000000) return error("Thumbnail is too large", 413);
  const now = new Date().toISOString();
  const updates: D1PreparedStatement[] = [];
  if (binary && match) {
    updates.push(env.DB.prepare("UPDATE sketches SET thumbnail = ?, thumbnail_type = ?, updated_at = ? WHERE id = ?")
      .bind(binary.buffer, match[1], now, sketch.id));
  }
  if (revisionMatch) {
    const revisionBinary = Uint8Array.from(atob(revisionMatch[2]), (character) => character.charCodeAt(0));
    if (revisionBinary.byteLength > 100000) return error("Revision thumbnail is too large", 413);
    const revisionId = typeof body.revisionId === "string" ? body.revisionId : sketch.current_revision_id;
    updates.push(
      env.DB.prepare("UPDATE sketch_revisions SET thumbnail = ?, thumbnail_type = ? WHERE id = ? AND sketch_id = ?")
        .bind(revisionBinary.buffer, revisionMatch[1], revisionId, sketch.id),
    );
  }
  await env.DB.batch(updates);
  return json({ ok: true });
}

async function deleteSketch(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  if (roomActive(sketch)) {
    const object = env.ROOMS.get(env.ROOMS.idFromName(sketch.room_id!));
    await object.fetch(new Request("https://room.internal/close", { method: "POST" }));
  }
  await env.DB.prepare("DELETE FROM sketches WHERE id = ?").bind(sketch.id).run();
  return json({ ok: true });
}

async function getThumbnail(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canRead(user, sketch)) return error("Sketch not found", 404);
  return thumbnailResponse(env, sketch.id);
}

async function thumbnailResponse(env: Env, sketchId: string): Promise<Response> {
  const row = await env.DB.prepare("SELECT thumbnail, thumbnail_type FROM sketches WHERE id = ?")
    .bind(sketchId).first<{ thumbnail: ArrayBuffer | number[] | null; thumbnail_type: string | null }>();
  if (!row?.thumbnail) return new Response(null, { status: 404 });
  const bytes = Array.isArray(row.thumbnail) ? Uint8Array.from(row.thumbnail) : row.thumbnail;
  return new Response(bytes, {
    headers: {
      "Content-Type": row.thumbnail_type ?? "image/jpeg",
      "Cache-Control": "private, max-age=300",
    },
  });
}

async function getRevisionThumbnail(env: Env, user: AppUser, sketch: SketchRow, revisionId: string): Promise<Response> {
  if (!canRead(user, sketch)) return error("Sketch not found", 404);
  const row = await env.DB.prepare(
    "SELECT thumbnail, thumbnail_type FROM sketch_revisions WHERE id = ? AND sketch_id = ?",
  ).bind(revisionId, sketch.id).first<{ thumbnail: ArrayBuffer | number[] | null; thumbnail_type: string | null }>();
  if (!row?.thumbnail) return getThumbnail(env, user, sketch);
  const bytes = Array.isArray(row.thumbnail) ? Uint8Array.from(row.thumbnail) : row.thumbnail;
  return new Response(bytes, {
    headers: {
      "Content-Type": row.thumbnail_type ?? "image/jpeg",
      "Cache-Control": "private, max-age=300",
    },
  });
}

async function listRevisions(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canRead(user, sketch)) return error("Sketch not found", 404);
  const result = await env.DB.prepare(
     `SELECT r.id, r.kind, r.action, r.source_revision_id, r.trigger, r.created_at, r.compiled,
             u.display_name AS created_by_name, CASE WHEN r.id = ? THEN 1 ELSE 0 END AS saved
      FROM sketch_revisions r JOIN users u ON u.id = r.created_by
      WHERE r.sketch_id = ? ORDER BY r.created_at DESC`,
  ).bind(sketch.saved_revision_id, sketch.id).all();
  return json({ revisions: result.results.map((row) => ({
    id: row.id,
    kind: row.kind,
    action: row.action ?? (row.kind === "manual" ? "save" : row.kind),
    sourceRevisionId: row.source_revision_id ?? null,
    trigger: row.trigger ?? null,
    createdAt: row.created_at,
    createdByName: row.created_by_name,
    compiled: Boolean(row.compiled),
    saved: Boolean(row.saved),
    thumbnailUrl: `/api/sketches/${sketch.id}/revisions/${row.id}/thumbnail`,
  })) });
}

async function roomSketchById(env: Env, roomId: string): Promise<SketchRow | null> {
  const room = await env.DB.prepare("SELECT sketch_id FROM multiuser_rooms WHERE id = ? AND archived_at IS NULL")
    .bind(roomId).first<{ sketch_id: string }>();
  return room ? sketchById(env, room.sketch_id) : null;
}

async function listRooms(env: Env, user: AppUser): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT k.*, u.display_name AS owner_name, s.name AS section_name,
            p.title AS source_title, p.source_type,
            r.id AS room_id, r.archived_at AS room_archived_at
     FROM multiuser_rooms r
     JOIN sketches k ON k.id = r.sketch_id
     JOIN users u ON u.id = k.owner_id
     LEFT JOIN sections s ON s.id = k.section_id
     LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
     WHERE r.archived_at IS NULL AND k.editable_by = 'everyone'
       AND (k.owner_id = ? OR k.visibility = 'professor')
     ORDER BY r.updated_at DESC`,
  ).bind(user.id).all<SketchRow>();
  return json({ rooms: result.results.map((room) => sketchSummary(user, room)) });
}

async function deleteRoom(env: Env, user: AppUser, roomId: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const room = await env.DB.prepare("SELECT sketch_id FROM multiuser_rooms WHERE id = ?").bind(roomId).first<{ sketch_id: string }>();
  if (!room) return error("Room not found", 404);
  const object = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  await object.fetch(new Request("https://room.internal/close", { method: "POST" }));
  await env.DB.prepare("DELETE FROM sketches WHERE id = ?").bind(room.sketch_id).run();
  return json({ ok: true });
}

async function openRoomSocket(request: Request, env: Env, user: AppUser, roomId: string): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return error("Expected WebSocket", 426);
  const sketch = await roomSketchById(env, roomId);
  if (!sketch || sketch.editable_by !== "everyone" || !canRead(user, sketch)) return error("Room not found", 404);
  const headers = new Headers(request.headers);
  headers.set("x-room-id", roomId);
  headers.set("x-room-user-id", user.id);
  headers.set("x-room-user-name", user.displayName);
  const forwarded = new Request(request, { headers });
  const room = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  return room.fetch(forwarded);
}

async function adminData(env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const [users, sections, categories, classes] = await Promise.all([
    env.DB.prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.section_id, u.class, s.name AS section_name, u.created_at
       FROM users u LEFT JOIN sections s ON s.id = u.section_id
       ORDER BY u.role, u.display_name`,
    ).all(),
    env.DB.prepare("SELECT id, name FROM sections ORDER BY name").all(),
    env.DB.prepare("SELECT name, description FROM category_order ORDER BY position").all(),
    env.DB.prepare("SELECT name FROM class_values ORDER BY position").all(),
  ]);
  return json({ users: users.results, sections: sections.results, categories: categories.results, classes: classes.results.map((row) => String((row as { name: string }).name)) });
}

async function classValues(env: Env): Promise<Response> {
  const result = await env.DB.prepare("SELECT name FROM class_values ORDER BY position").all();
  return json({ classes: result.results.map((row) => String((row as { name: string }).name)) });
}

async function updateClassValues(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const body = await requestBody(request);
  const classes = Array.isArray(body.classes) ? body.classes.map(String).map((name) => name.trim()).filter(Boolean) : [];
  if (new Set(classes).size !== classes.length) return error("Classes must be unique");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET class = '' WHERE class NOT IN (SELECT value FROM json_each(?))").bind(JSON.stringify(classes)),
    env.DB.prepare("UPDATE sketches SET class = '' WHERE class NOT IN (SELECT value FROM json_each(?))").bind(JSON.stringify(classes)),
    env.DB.prepare("DELETE FROM class_values"),
    ...classes.map((name, position) => env.DB.prepare("INSERT INTO class_values (name, position) VALUES (?, ?)").bind(name, position)),
  ]);
  return json({ classes });
}

async function categoryOrder(env: Env): Promise<Response> {
  const result = await env.DB.prepare("SELECT name AS id, description AS name FROM category_order ORDER BY position").all();
  return json({ categories: result.results });
}

async function updateCategoryOrder(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const body = await requestBody(request);
  const categories = Array.isArray(body.categories) ? body.categories.map((value) => {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    return {
      id: String(item.id ?? "").trim().slice(0, 120),
      originalId: String(item.originalId ?? "").trim().slice(0, 120),
      name: String(item.name ?? "").trim().slice(0, 120),
    };
  }) : [];
  if (categories.some((category) => !category.id || !category.name)) return error("Category ID and name are required");
  if (new Set(categories.map((category) => category.id)).size !== categories.length) return error("Category IDs must be unique");
  const originalIds = categories.map((category) => category.originalId).filter(Boolean);
  if (new Set(originalIds).size !== originalIds.length) return error("Original category IDs must be unique");
  const previous = await env.DB.prepare("SELECT name FROM category_order").all();
  const previousIds = new Set((previous.results as Array<{ name: string }>).map((row) => row.name));
  if (categories.some((category) => category.originalId && !previousIds.has(category.originalId))) return error("Category changed; reload and try again", 409);
  const next = new Set(categories.map((category) => category.originalId));
  const statements = [];
  for (const row of previous.results as Array<{ name: string }>) {
    if (!next.has(row.name)) statements.push(env.DB.prepare("UPDATE sketches SET category = '' WHERE category = ?").bind(row.name));
  }
  const renames = categories.filter((category) => category.originalId && category.originalId !== category.id).map((category) => ({ ...category, temporaryId: `category-rename-${crypto.randomUUID()}` }));
  for (const category of renames) {
    statements.push(env.DB.prepare("UPDATE sketches SET category = ? WHERE category = ?").bind(category.temporaryId, category.originalId));
  }
  for (const category of renames) {
    statements.push(env.DB.prepare("UPDATE sketches SET category = ? WHERE category = ?").bind(category.id, category.temporaryId));
  }
  statements.push(env.DB.prepare("DELETE FROM category_order"));
  for (const [position, category] of categories.entries()) statements.push(env.DB.prepare("INSERT INTO category_order (name, description, position) VALUES (?, ?, ?)").bind(category.id, category.name, position));
  await env.DB.batch(statements);
  return json({ categories: categories.map((category) => ({ id: category.id, name: category.name })) });
}

async function createUser(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const body = await requestBody(request);
  const username = String(body.username ?? "").trim().slice(0, 80);
  const displayName = String(body.displayName ?? "").trim().slice(0, 120);
  const password = String(body.password ?? "");
  const role = body.role === "admin" ? "admin" : body.role === "student" ? "student" : "";
  const sectionId = body.sectionId ? String(body.sectionId) : null;
  const className = String(body.className ?? "").trim().slice(0, 80);
  if (!/^[a-z0-9._-]{2,80}$/i.test(username)) return error("Invalid username");
  if (!displayName) return error("Display name is required");
  if (!role) return error("Role is required");
  if (password.length < 10) return error("Password must be at least 10 characters");
  if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
  if (role === "student") {
    const section = sectionId && await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(sectionId).first();
    if (!section) return error("Section is required");
  }
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const statements = [env.DB.prepare(
    `INSERT INTO users
     (id, username, display_name, password_salt, password_hash, role, section_id, class, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, username, displayName, salt, await passwordHash(password, salt), role, role === "student" ? sectionId : null, className, now)];
  if (role === "student") {
    const sketchId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const tweaks = "{}";
    const partyShaderTitle = `${username}'s Collaborative Shader`;
    const partyShaderNote = `This is ${username}'s shader, but can be edited by other classmates. Share the browser URL to work on it together.`;
    statements.push(
      env.DB.prepare(
        `INSERT INTO sketches
         (id, owner_id, section_id, class, title, visibility, editable_by, is_draft, current_revision_id, saved_revision_id, saved_at, source_sketch_id, created_at, updated_at, note, category, purpose)
         VALUES (?, ?, ?, ?, ?, 'private', 'everyone', 0, ?, ?, ?, NULL, ?, ?, ?, '', 'party')`,
      ).bind(sketchId, id, sectionId, className, partyShaderTitle, revisionId, revisionId, now, now, now, partyShaderNote),
      env.DB.prepare(
        `INSERT INTO sketch_revisions
         (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, source_revision_id, trigger, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'create', 'create', NULL, NULL, ?, ?)`,
      ).bind(revisionId, sketchId, partyShaderSource, tweaks, await sha256(`${partyShaderSource}\u0000${tweaks}`), id, now),
      env.DB.prepare(
        `INSERT INTO multiuser_rooms (id, sketch_id, created_by, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, ?)`,
      ).bind(sketchId, sketchId, id, now, now),
    );
  }
  await env.DB.batch(statements);
  return json({ id }, 201);
}

async function updateStudent(request: Request, env: Env, user: AppUser, id: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const existing = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<Record<string, string | null>>();
  if (!existing) return error("User not found", 404);
  const body = await requestBody(request);
  const username = body.username === undefined ? String(existing.username) : String(body.username).trim().slice(0, 80);
  const displayName = body.displayName === undefined ? String(existing.display_name) : String(body.displayName).trim().slice(0, 120);
  const role = body.role === undefined ? String(existing.role) : body.role === "admin" ? "admin" : body.role === "student" ? "student" : "";
  const sectionId = body.sectionId === undefined ? existing.section_id : body.sectionId === null ? null : String(body.sectionId);
  const className = body.className === undefined ? String(existing.class ?? "") : String(body.className).trim().slice(0, 80);
  if (!/^[a-z0-9._-]{2,80}$/i.test(username)) return error("Invalid username");
  if (!displayName) return error("Display name is required");
  if (!role) return error("Role is required");
  if (role === "student") {
    const section = sectionId && await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(sectionId).first();
    if (!section) return error("Section is required");
  }
  if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
  const password = typeof body.password === "string" ? body.password : "";
  if (password && password.length < 10) return error("Password must be at least 10 characters");
  if (password) {
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    await env.DB.prepare(
      "UPDATE users SET username = ?, display_name = ?, role = ?, section_id = ?, password_salt = ?, password_hash = ? WHERE id = ?",
    ).bind(username, displayName, role, role === "student" ? sectionId : null, salt, await passwordHash(password, salt), id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id).run();
  } else {
    await env.DB.prepare("UPDATE users SET username = ?, display_name = ?, role = ?, section_id = ? WHERE id = ?")
      .bind(username, displayName, role, role === "student" ? sectionId : null, id).run();
  }
  await env.DB.prepare("UPDATE users SET class = ? WHERE id = ?").bind(className, id).run();
  if (existing.role === "student" && (role !== existing.role || sectionId !== existing.section_id)) {
    await env.DB.prepare("UPDATE sketches SET section_id = ?, updated_at = ? WHERE owner_id = ?")
      .bind(role === "student" ? sectionId : null, new Date().toISOString(), id).run();
  }
  return json({ ok: true });
}

async function deleteStudent(env: Env, user: AppUser, id: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const existing = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(id).first();
  if (!existing) return error("User not found", 404);
  const sketches = await env.DB.prepare("SELECT id FROM sketches WHERE owner_id = ? AND purpose IS NULL LIMIT 1").bind(id).first();
  if (sketches) return error("This user owns sketches; delete or transfer them first", 409);
  const party = await env.DB.prepare(
    `SELECT r.id FROM multiuser_rooms r
     JOIN sketches k ON k.id = r.sketch_id
     WHERE k.owner_id = ? AND k.purpose = 'party'`,
  ).bind(id).first<{ id: string }>();
  if (party) {
    const object = env.ROOMS.get(env.ROOMS.idFromName(party.id));
    await object.fetch(new Request("https://room.internal/close", { method: "POST" }));
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM sketches WHERE owner_id = ? AND purpose = 'party'").bind(id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id),
  ]);
  return json({ ok: true });
}

async function updateProfile(request: Request, env: Env, user: AppUser): Promise<Response> {
  const body = await requestBody(request);
  const displayName = String(body.displayName ?? "").trim().slice(0, 120);
  if (!displayName) return error("Display name is required");
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(displayName, user.id).run();
  return json({ user: { ...publicUser(user), displayName } });
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/assets/") && request.method === "GET") {
    const assetPath = url.pathname.slice("/api/assets/".length);
    const upstream = await fetch(`https://pub-cd02ffa58e624826855429058fd2fac1.r2.dev/${assetPath}`);
    const headers = new Headers(upstream.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cache-Control", headers.get("Cache-Control") ?? "public, max-age=86400");
    return new Response(upstream.body, { status: upstream.status, headers });
  }
  const parts = url.pathname.split("/").filter(Boolean).slice(1);
  try {
    if (request.method === "POST" && parts.join("/") === "auth/login") return handleLogin(request, env);
    if (request.method === "POST" && parts.join("/") === "auth/logout") return handleLogout(request, env);
    if (request.method === "GET" && parts[0] === "public" && parts[1] && parts.length === 2) return getPublicSketch(env, parts[1]);
    if (request.method === "GET" && parts[0] === "public" && parts[1] && parts[2] === "thumbnail") {
      const publicRow = await env.DB.prepare("SELECT id FROM sketches WHERE public_slug = ?").bind(parts[1]).first<{ id: string }>();
      return publicRow ? thumbnailResponse(env, publicRow.id) : error("Sketch not found", 404);
    }
    const user = await currentUser(request, env);
    if (!user) return error("Authentication required", 401);
    if (request.method === "GET" && parts.join("/") === "auth/me") return json({ user: publicUser(user) });
    if (request.method === "PATCH" && parts.join("/") === "auth/profile") return updateProfile(request, env, user);
    if (request.method === "GET" && parts.join("/") === "sections") {
      const result = await env.DB.prepare("SELECT id, name FROM sections ORDER BY name").all();
      return json({ sections: result.results });
    }
    if (request.method === "GET" && parts.join("/") === "categories") return categoryOrder(env);
    if (request.method === "GET" && parts.join("/") === "classes") return classValues(env);
    if (request.method === "PATCH" && parts.join("/") === "admin/categories") return updateCategoryOrder(request, env, user);
    if (request.method === "PATCH" && parts.join("/") === "admin/classes") return updateClassValues(request, env, user);
    if (parts[0] === "admin" && parts[1] === "users" && parts.length === 2 && request.method === "GET") return adminData(env, user);
    if (parts[0] === "admin" && parts[1] === "users" && parts.length === 2 && request.method === "POST") return createUser(request, env, user);
    if (parts[0] === "admin" && parts[1] === "users" && parts[2] && request.method === "PATCH") return updateStudent(request, env, user, parts[2]);
    if (parts[0] === "admin" && parts[1] === "users" && parts[2] && request.method === "DELETE") return deleteStudent(env, user, parts[2]);
    if (parts[0] === "rooms" && parts.length === 1 && request.method === "GET") return listRooms(env, user);
    if (parts[0] === "rooms" && parts[1] === "live" && parts[2] && request.method === "GET") return openRoomSocket(request, env, user, parts[2]);
    if (parts[0] === "rooms" && parts[1] && parts.length === 2 && request.method === "DELETE") return deleteRoom(env, user, parts[1]);
    if (parts[0] !== "sketches") return error("Not found", 404);
    if (parts.length === 1 && request.method === "GET") return listSketches(request, env, user);
    if (parts.length === 1 && request.method === "POST") return createSketch(request, env, user);
    const sketch = parts[1] ? await sketchById(env, parts[1]) : null;
    if (!sketch) return error("Sketch not found", 404);
    if (parts.length === 2 && request.method === "GET") return getSketch(env, user, sketch.id, url.searchParams.get("revision") ?? undefined);
    if (parts.length === 2 && request.method === "PATCH") return updateSketch(request, env, user, sketch);
    if (parts.length === 2 && request.method === "DELETE") return deleteSketch(env, user, sketch);
    if (parts[2] === "public-link" && parts.length === 3 && request.method === "POST") return createPublicLink(env, user, sketch);
    if (parts[2] === "public-link" && parts.length === 3 && request.method === "DELETE") return revokePublicLink(env, user, sketch);
    if (parts[2] === "revisions" && parts.length === 3 && request.method === "GET") return listRevisions(env, user, sketch);
    if (parts[2] === "revisions" && parts.length === 3 && request.method === "POST") {
      if (!canManage(user, sketch)) return error("Forbidden", 403);
      if (roomActive(sketch)) {
        const body = await requestBody(request);
        if (body.kind !== "manual") return error("Collaborative sketches only support manual snapshots", 403);
        const object = env.ROOMS.get(env.ROOMS.idFromName(sketch.room_id!));
        const snapshot = await object.fetch(new Request("https://room.internal/snapshot", {
          method: "POST",
          headers: { "x-room-user-id": user.id, "x-room-user-name": user.displayName, "x-snapshot-kind": "manual" },
        }));
        if (!snapshot.ok) return error("Could not snapshot the collaborative sketch", 503);
        const current = await sketchById(env, sketch.id);
        return json({ id: current?.saved_revision_id ?? sketch.saved_revision_id, unchanged: false });
      }
      return json(await addRevision(env, user, sketch, await requestBody(request)));
    }
    if (parts[2] === "revisions" && parts[3] && parts[4] === "thumbnail" && request.method === "GET") {
      return getRevisionThumbnail(env, user, sketch, parts[3]);
    }
    if (parts[2] === "revisions" && parts[3] && parts.length === 4 && request.method === "GET") {
      return getSketch(env, user, sketch.id, parts[3]);
    }
    if (parts[2] === "thumbnail" && request.method === "GET") return getThumbnail(env, user, sketch);
    if (parts[2] === "thumbnail" && request.method === "PUT") return saveThumbnail(request, env, user, sketch);
    return error("Not found", 404);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return error(message, 400);
  }
};
