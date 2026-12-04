import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JoseKey } from "@atproto/jwk-jose";
import site from "../site.config.json" with { type: "json" };
import { importSpacesKey, sealSpacesData, toBase64 } from "../server/spacesCrypto.ts";

const project = new URL("../", import.meta.url);
const origin = process.env.SHADERTOWN_CLASSROOM_TEST_ORIGIN ?? "https://classroom.test";
const teacher = "did:web:teacher.example";
const student = "did:web:student.example";
const peer = "did:web:peer.example";
const space = `at:space/${teacher}/dev.pages.shadertown.studio/classroom`;
const query = new URLSearchParams({ space });
const handles = new Map([[teacher, "teacher.example"], [student, "student.example"], [peer, "peer.example"]]);
const info = "dev.pages.shadertown.studio.info";
const shader = "void main() { gl_FragColor = vec4(1.0); }";

async function setup(t, projected = false) {
  const cache = new URL("node_modules/.cache/", project);
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(fileURLToPath(new URL("studio-classroom-", cache)));
  const outfile = `${dir}/routes.mjs`;
  t.after(() => rm(dir, { recursive: true, force: true }));
  await build({
    entryPoints: [fileURLToPath(new URL("server/studioRoutes.ts", project))],
    bundle: true, packages: "external", platform: "node", format: "esm", outfile,
  });
  const { studioActorRoute, studioRoute, studioUser } = await import(pathToFileURL(outfile));
  const records = new Map();
  const blobs = new Map();
  const members = new Map();
  const publications = new Map();
  const put = (repo, collection, rkey, value) => records.set(`${repo}/${collection}/${rkey}`, structuredClone(value));
  put(teacher, info, "self", { $type: info, title: "Test Space", createdAt: new Date().toISOString() });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const migrations = new URL("migrations/", project);
  for (const migration of (await readdir(migrations)).filter(file => file.endsWith(".sql")).sort()) {
    db.exec(await readFile(new URL(migration, migrations), "utf8"));
  }
  const env = {
    DB: { batch(statements) { return Promise.all(statements.map(statement => statement.all())); }, prepare(sql) {
      return { bind(...args) {
        const statement = db.prepare(sql);
        return {
          async all() { return { results: statement.all(...args) }; },
          async first(column) { const result = statement.get(...args); return column ? result?.[column] ?? null : result ?? null; },
          async run() { return { meta: { changes: statement.run(...args).changes } }; },
        };
      } };
    } },
    ROOMS: { idFromName: name => name, get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
    TEXTURES: {
      async put(key, value) { publications.set(key, value); },
      async delete(keys) { for (const key of [keys].flat()) publications.delete(key); },
      async get(key) { const value = publications.get(key); return value === undefined ? null : { json: async () => JSON.parse(value) }; },
    },
  };
  function actor(did) {
    const handle = handles.get(did);
    const resolveIdentity = async id => ({
      did: handles.has(id) ? id : [...handles].find(([, candidate]) => candidate === id)?.[0],
      handle: handles.get(id) ?? id,
    });
    function writable() {
      if (did !== teacher && !members.get(did)?.write) throw Object.assign(new Error("Read-only member"), { status: 403 });
    }
    const client = {
      async authorize() {
        if (did !== teacher && !members.has(did)) throw Object.assign(new Error("Not a member"), { status: 403 });
      },
      async getRecord(collection, key, { repo }) {
        if (did !== teacher && !members.has(did)) throw Object.assign(new Error("Not a member"), { status: 403 });
        const value = records.get(`${repo}/${collection}/${key}`);
        if (!value) throw Object.assign(new Error("Missing record"), { error: "RecordNotFound" });
        return { body: { value: structuredClone(value) } };
      },
      async listRecords({ repo, collection }) {
        const prefix = `${repo}/${collection}/`;
        return { body: { records: [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({
          rkey: key.slice(prefix.length), value: structuredClone(value),
        })) } };
      },
      async listWriters() {
        return { body: { repos: [...members.values()].filter(member => member.write).map(member => ({
          $type: "com.atproto.space.defs#repoWrite", repo: member.did, repoRev: "rev",
        })) } };
      },
      async putRecord(value, key) { writable(); put(did, value.$type, key, value); },
      async deleteRecord(collection, key) { writable(); records.delete(`${did}/${collection}/${key}`); },
      async getBlob({ cid }) { return { body: blobs.get(cid) }; },
    };
    return {
      did, handle, resolveIdentity, stream: projected ? { db: env.DB, origin } : undefined, clients: new Map([[space, client]]),
      session: { async getTokenInfo() { return { scope: "blob:image/jpeg blob:image/png blob:image/webp" }; }, async fetchHandler(path, init) {
        const { pathname, searchParams } = new URL(path, origin);
        const method = pathname.split("/").at(-1);
        const input = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
        if (method === "com.atproto.space.getSpace") return Response.json({ policy: { $type: "com.atproto.memberspace.policy" } });
        if (method === "com.atproto.space.getLatestCommit") return Response.json({ commit: { rev: "rev" } });
        if (method === "com.atproto.space.listSpaces") return Response.json({ spaces: did === teacher ? [{ space }] : [] });
        if (method === "com.atproto.space.listRecords" && searchParams.get("collection")?.endsWith(".link")) {
          return Response.json({ records: did !== teacher && members.has(did) ? [{ value: { $type: "dev.pages.shadertown.account.link", uri: space, title: "Test Space" } }] : [] });
        }
        if (method === "com.atproto.memberspace.listMembers") return Response.json({ members: [...members.values()] });
        if (method === "com.atproto.memberspace.putMembers") {
          for (const member of input.members) members.set(member.did, member);
          return new Response(null, { status: 200 });
        }
        if (method === "com.atproto.repo.uploadBlob") {
          writable();
          const bytes = Buffer.from(init.body);
          const data = Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), createHash("sha256").update(bytes).digest()]);
          const chars = "abcdefghijklmnopqrstuvwxyz234567";
          const bits = [...data].map(byte => byte.toString(2).padStart(8, "0")).join("");
          const cid = "b" + (bits.match(/.{1,5}/g) ?? []).map(group => chars[parseInt(group.padEnd(5, "0"), 2)]).join("");
          blobs.set(cid, bytes);
          return Response.json({ blob: { $type: "blob", ref: { $link: cid }, size: bytes.length, mimeType: init.headers["Content-Type"] } });
        }
        if (method === "com.atproto.space.applyWrites" || method === "com.atproto.space.createRecord") {
          writable();
          assert.equal(input.repo, did);
          const writes = input.writes ?? [{ $type: "#create", ...input, value: input.record }];
          for (const write of writes) {
            if (write.$type.endsWith("#create") && records.has(`${did}/${write.collection}/${write.rkey}`)) {
              return Response.json({ error: "RecordAlreadyExists" }, { status: 400 });
            }
          }
          for (const write of writes) put(did, write.collection, write.rkey, write.value);
          return new Response(null, { status: 200 });
        }
        throw new Error(`Unexpected fixture XRPC call ${method}`);
      } },
    };
  }
  async function route(did, request) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").slice(2).map(decodeURIComponent);
    if (url.pathname === "/api/auth/me") return Response.json({ user: studioUser(actor(did), {}) });
    if (url.pathname === "/api/library") return Response.json({ packs: [], textures: [] });
    try {
      return parts[0] === "spaces" ? await studioActorRoute(request, actor(did), env, parts.slice(1))
        : parts[0] === "sketches" && parts[1] ? await studioActorRoute(request, actor(did), env, parts.slice(2), parts[1])
          : await studioActorRoute(request, actor(did), env, parts);
    } catch (error) {
      if (error.status) return Response.json({ error: error.message }, { status: error.status });
      throw error;
    }
  }
  async function api(did, path, method = "GET", data, expected = 200) {
    const response = await route(did, new Request(new URL(path, origin), {
      method, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }));
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  return { api, route, publications, studioRoute, db, env };
}

async function invite(api, did, sectionId = "section-1") {
  return api(teacher, `/api/spaces/members?${query}`, "PUT", {
    handle: handles.get(did), classroomRole: "student", sectionId, className: "Shaders",
  });
}

test("projected classroom lists honor membership, current writers, section and account state", async t => {
  const { db, api } = await setup(t, true);
  await api(teacher, `/api/spaces/classroom?${query}`, "PATCH", { classes: ["Shaders"] });
  await invite(api, student);
  const collection = space.split("/")[2] + ".sketch";
  const record = { $type: collection, title: "Indexed", head: "rev", visibility: "class", sectionId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  db.prepare("INSERT INTO studio_stream_spaces VALUES (?, ?, ?, unixepoch()+60)").run(origin, space, teacher);
  const put = db.prepare("INSERT INTO studio_stream_sketches VALUES (?, ?, ?, ?, ?)");
  put.run(origin, space, teacher, "one", JSON.stringify(record));
  put.run(origin, space, teacher, "two", JSON.stringify({ ...record, visibility: "private" }));
  put.run(origin, space, peer, "three", JSON.stringify(record));
  put.run(origin, space, teacher, "four", JSON.stringify({ ...record, sectionId: "section-2" }));
  const path = `/api/spaces/classroom/sketches?${query}&list=class`;
  assert.deepEqual((await api(student, path)).sketches.map(row => row.title), ["Indexed"]);
  const { sketch: party } = await api(teacher, "/api/sketches", "POST", {
    space, shader, title: "Teacher Party Shader", purpose: "party", visibility: "professor", sectionId: "",
  }, 201);
  const rooms = `/api/spaces/classroom/sketches?${query}&list=rooms`;
  assert.deepEqual((await api(student, rooms)).sketches.map(row => row.id), [party.id]);
  await api(peer, path, "GET", undefined, 403);
  db.prepare("INSERT INTO studio_stream_account VALUES (?, ?, 0)").run(origin, teacher);
  assert.deepEqual((await api(student, path)).sketches, []);
  db.prepare("UPDATE studio_stream_account SET active=1").run();
  assert.deepEqual((await api(student, path)).sketches, []);
});

test("classroom metadata, section eligibility, forks, shared revisions, demos and Showcase use the same Space", async t => {
  const { api, publications } = await setup(t);
  const catalog = `/api/spaces/classroom?${query}`;
  await api(teacher, catalog, "PATCH", { categories: [{ id: "assignment-3", name: "Assignment 3" }], classes: ["Shaders"] });
  await invite(api, student);
  await invite(api, peer, "section-2");
  await api(student, `/api/spaces/profile?${query}`, "PATCH", { displayName: "Student Display" });
  const create = (did, input) => api(did, "/api/sketches", "POST", { space, shader, ...input }, 201).then(result => result.sketch);
  const list = (did, list) => api(did, `/api/spaces/classroom/sketches?${query}&list=${list}`).then(result => result.sketches);
  const source = await create(teacher, { title: "Assignment 3 source", visibility: "professor" });
  const first = await create(student, {
    title: "Student submission", action: "fork", sourceSketchId: source.id, category: "assignment-3", visibility: "class",
  });
  const second = await create(peer, { title: "Peer submission", action: "fork", sourceSketchId: first.id, visibility: "class" });
  assert.equal(first.ownerName, "Student Display");
  assert.equal(first.sectionId, "section-1");
  assert.equal(first.className, "Shaders");
  assert.deepEqual(second.provenance.map(source => source.ancestorId), [first.id, source.id]);
  assert.equal(second.provenance[0].ownerName, "Student Display");
  assert.deepEqual((await list(peer, "class")).map(row => row.id), [second.id]);
  assert.equal((await api(peer, `/api/sketches/${first.id}`)).sketch.title, first.title);
  assert.equal((await list(teacher, "class")).length, 2);

  await api(teacher, catalog, "PATCH", { categories: [{ originalId: "assignment-3", id: "week-3", name: "Week Three" }] });
  assert.equal((await api(student, `/api/sketches/${first.id}`)).sketch.category, "week-3");
  const showcaseConfig = `/api/spaces/showcase/config?${query}`;
  const config = await api(teacher, showcaseConfig);
  assert.equal(config.catalog.find(row => row.id === first.id).ownerName, "Student Display");
  await api(teacher, showcaseConfig, "PUT", { ...config, queue: [{ id: first.id, kind: "sketch" }] });
  await api(teacher, `/api/spaces/showcase/public-link?${query}`, "POST");
  const release = [...publications.values()].map(value => JSON.parse(value)).find(value => value.showcase);
  assert.equal(release.showcase.groups[0].items[0].ownerName, "Student Display");
  assert.equal(release.showcase.groups[0].items[0].ownerUsername, handles.get(student));

  await api(student, `/api/sketches/${first.id}`, "PATCH", { editableBy: "everyone", visibility: "private" });
  assert.equal((await list(teacher, "class")).some(row => row.id === first.id), false);
  const opened = (await api(peer, `/api/sketches/${first.id}`)).sketch;
  assert.equal(opened.editable, true);
  assert.equal(opened.manageable, false);
  await api(peer, `/api/sketches/${first.id}`, "PATCH", { title: "Cannot rename" }, 403);
  const saved = await api(peer, `/api/sketches/${first.id}/revisions`, "POST", {
    kind: "manual", action: "save", baseRevisionId: opened.savedRevisionId, shader: shader + "\n// peer edit",
  });
  const updated = (await api(student, `/api/sketches/${first.id}`)).sketch;
  assert.equal(updated.revisionId, saved.id);
  assert.match(updated.shader, /peer edit/);
  assert.equal((await api(teacher, `/api/sketches/${source.id}`)).sketch.shader, shader);

  const items = [{ id: "clip-one", sketchId: first.id, duration: 4 }];
  const { demo } = await api(student, "/api/demos", "POST", {
    space, title: "Student demo", note: "Keep me", category: "week-3", visibility: "class", items, fadeInDuration: 0.3,
  }, 201);
  assert.equal(demo.category, "week-3");
  assert.equal(demo.sectionId, "section-1");
  const demoEdit = (await api(student, `/api/demos/${demo.id}`, "PATCH", { note: "Edited note", baseVersion: demo.editVersion })).demo;
  assert.deepEqual(demoEdit.items, demo.items);
  assert.equal(demoEdit.fadeInDuration, demo.fadeInDuration);
  assert.equal(demoEdit.category, demo.category);
  const copiedDemo = (await api(peer, `/api/demos/${demo.id}/copy`, "POST", { action: "fork" })).demo;
  assert.equal(copiedDemo.sourceDemoId, demo.id);
  assert.equal(copiedDemo.sourceRevisionId, demoEdit.revisionId);
  assert.equal(copiedDemo.visibility, "private");
  assert.equal(copiedDemo.category, demo.category);
  const savedDemo = (await api(peer, `/api/demos/${demo.id}/copy`, "POST", { action: "save_as" })).demo;
  assert.equal(savedDemo.title, "Student demo (Copy)");
  assert.equal(savedDemo.sourceDemoId, undefined);
  const copiedShader = (await api(peer, `/api/sketches/${savedDemo.items[0].sketchId}`)).sketch;
  assert.equal(copiedShader.owned, true);
  assert.equal(copiedShader.sourceSketchId, first.id);
  const room = await create(teacher, { title: "Section 1 Party", purpose: "party", visibility: "professor", sectionId: "section-1" });
  assert.equal((await list(student, "rooms"))[0].id, room.id);
  assert.deepEqual(await list(peer, "rooms"), []);
  await api(peer, `/api/sketches/${room.id}`, "GET", undefined, 403);
  assert.equal((await api(teacher, `/api/sketches/${room.id}`)).sketch.room.id, room.id);
  await api(teacher, `/api/sketches/${room.id}`, "DELETE", {});
  assert.deepEqual(await list(student, "rooms"), []);

  await api(teacher, catalog, "PATCH", { categories: [] });
  assert.equal((await api(student, `/api/demos/${demo.id}`)).demo.category, "");
  assert.equal((await list(student, "my"))[0].category, "");
});

test("Spaces discovery reads a valid OAuth token while the refresh lock is held", async t => {
  const { studioRoute, db, env } = await setup(t);
  const localOrigin = "http://127.0.0.1:8788";
  const pds = "https://space-fixture.example";
  const cookie = "1".repeat(64);
  const hash = createHash("sha256").update(cookie).digest("hex");
  const storageKey = toBase64(crypto.getRandomValues(new Uint8Array(32)));
  const key = await importSpacesKey(storageKey);
  const dpop = await JoseKey.generate(["ES256"]);
  const payload = JSON.stringify({
    dpopJwk: dpop.privateJwk,
    authMethod: { method: "none" },
    tokenSet: {
      iss: pds, aud: pds, sub: teacher, scope: "atproto",
      token_type: "DPoP", access_token: "fixture-access-token",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    },
  });
  const sealed = toBase64(new Uint8Array(await sealSpacesData(key, `shadertown-studio-session:${localOrigin}:${hash}:${teacher}`, payload)));
  db.prepare(`INSERT INTO atproto_studio_sessions (token_hash, origin, did, handle, payload, expires_at, lock_id, lock_until)
    VALUES (?, ?, ?, ?, ?, unixepoch() + 300, 'other-request', unixepoch() + 60)`).run(hash, localOrigin, teacher, handles.get(teacher), sealed);

  const requests = [];
  t.mock.method(globalThis, "fetch", async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, pds);
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: pds,
        authorization_endpoint: pds + "/oauth/authorize",
        token_endpoint: pds + "/oauth/token",
        pushed_authorization_request_endpoint: pds + "/oauth/par",
        scopes_supported: ["atproto"],
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        dpop_signing_alg_values_supported: ["ES256"],
        token_endpoint_auth_signing_alg_values_supported: ["ES256"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
        require_pushed_authorization_requests: true,
      });
    }
    assert.equal(request.headers.get("Authorization"), "DPoP fixture-access-token");
    assert.ok(request.headers.get("DPoP"));
    requests.push(url.pathname);
    if (url.pathname === "/xrpc/com.atproto.space.listSpaces") return Response.json({ spaces: [{ space }] });
    assert.equal(url.pathname, "/xrpc/com.atproto.space.listRecords");
    return Response.json({ records: [] });
  });

  const request = new Request(localOrigin + "/api/spaces", {
    headers: { Cookie: `${site.slug}_spaces_session=${cookie}` },
  });
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    studioRoute(request, { ...env, ATPROTO_STORAGE_KEY: storageKey }, [])));
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).spaces.map(item => item.uri), [space]);
  }
  assert.equal(requests.length, 8);
  assert.equal(db.prepare("SELECT lock_id FROM atproto_studio_sessions WHERE token_hash = ?").get(hash).lock_id, "other-request");
});

test("teacher and student browser sessions file a shader and see the same settings", {
  skip: !process.env.SHADERTOWN_CLASSROOM_TEST_ORIGIN,
  timeout: 90_000,
}, async t => {
  const { chromium } = await import("playwright");
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(origin).hostname));
  const { api, route } = await setup(t);
  await api(teacher, `/api/spaces/classroom?${query}`, "PATCH", { classes: ["Shaders"] });
  await invite(api, student);
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  t.after(() => browser.close());

  async function open(did, intercept) {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    await context.route("**/api/**", async interception => {
      const raw = interception.request();
      const request = new Request(raw.url(), { method: raw.method(), headers: raw.headers(),
        ...(raw.postDataBuffer() ? { body: raw.postDataBuffer() } : {}) });
      const response = await intercept?.(request) ?? await route(did, request);
      await interception.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    return page;
  }
  const gateway = (headers = {}) => new Response("<!doctype html><title>Bad gateway</title>", {
    status: 502, headers: { "Content-Type": "text/html", ...headers },
  });
  const errors = [];
  let failedDiscovery = 0;
  let retriedDiscovery = 0;
  const recoveryPage = await open(student, request => {
    const { pathname } = new URL(request.url);
    if (pathname !== "/api/spaces") return;
    if (failedDiscovery === 0) {
      failedDiscovery++;
      return gateway({ "Retry-After": "60" });
    }
    retriedDiscovery++;
    if (retriedDiscovery === 1) return gateway();
  });
  recoveryPage.on("pageerror", error => errors.push(error.message));
  await recoveryPage.goto("/");
  await recoveryPage.locator("#library-status").getByText("Spaces request failed (HTTP 502)").waitFor();
  assert.equal(await recoveryPage.locator("#browse-new").isDisabled(), true);
  assert.equal(retriedDiscovery, 0);
  await recoveryPage.reload();
  await recoveryPage.locator("#browse-new:enabled").waitFor();
  assert.ok(retriedDiscovery >= 2);

  let failedShowcase = false;
  const teacherPage = await open(teacher, request => {
    const url = new URL(request.url);
    if (!failedShowcase && url.pathname === "/api/spaces/classroom/sketches" && url.searchParams.get("list") === "class") {
      failedShowcase = true;
      return gateway();
    }
  });
  let failedSession = false;
  let unexpectedDiscovery = 0;
  const studentPage = await open(student, request => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/spaces") {
      unexpectedDiscovery++;
      return Response.json({ spaces: [] });
    }
    if (!failedSession && pathname === "/api/spaces/session" && request.headers.get("referer")?.includes("/new-shader")) {
      failedSession = true;
      return gateway();
    }
  });
  teacherPage.on("pageerror", error => errors.push(error.message));
  studentPage.on("pageerror", error => errors.push(error.message));

  await teacherPage.goto(`/admin?${query}`);
  await teacherPage.locator(".admin-user-row").filter({ hasText: "student.example" }).waitFor();
  await teacherPage.locator("#admin-category-new").fill("exercises");
  await teacherPage.locator("#admin-category-add-button").click();
  await teacherPage.getByRole("textbox", { name: "Category display name" }).fill("Exercises");
  await teacherPage.locator("#admin-categories-save").click();
  await teacherPage.locator("#admin-categories-status").getByText("Saved", { exact: true }).waitFor();
  await teacherPage.locator(".admin-user-row").filter({ hasText: "student.example" }).getByRole("button", { name: "Edit" }).click();
  await teacherPage.locator("#admin-section").selectOption("section-2");
  await teacherPage.getByRole("button", { name: "Save User" }).click();
  await teacherPage.locator(".admin-user-row").filter({ hasText: "student.example" }).getByText(/Section 2/).waitFor();

  await studentPage.goto(`/browse?${query}`);
  await studentPage.locator("#browse-page:not([data-loading])").waitFor();
  await studentPage.locator("#header-signin").click();
  await studentPage.locator("#user-display-name").fill("Classroom Student");
  await studentPage.locator('#user-form button[type="submit"]').click();
  await studentPage.locator("#user-status").getByText("Saved", { exact: true }).waitFor();
  await studentPage.locator("#user-close").click();
  await studentPage.getByRole("button", { name: "New Shader", exact: true }).click();
  await studentPage.locator("#code-sketch").click();
  const editorForm = studentPage.locator(".sketch-metadata-settings");
  await editorForm.getByLabel("name", { exact: true }).fill("Classroom submission");
  await editorForm.getByLabel("category", { exact: true }).selectOption("exercises");
  await editorForm.getByLabel("show in", { exact: true }).selectOption("class");
  await studentPage.locator("#code-save-sketch").click();
  await studentPage.waitForURL(/\/sketch\/space~/);
  const sketchUrl = studentPage.url();

  await teacherPage.goto(`/browse?${query}&list=class`);
  await teacherPage.getByRole("heading", { name: "Exercises" }).waitFor();
  const card = teacherPage.locator(".library-card").filter({ hasText: "Classroom submission" });
  await card.getByText(/Classroom Student/).waitFor();
  await card.getByText(/Section 2/).waitFor();

  await studentPage.goto(`/browse?${query}&list=my`);
  const ownCard = studentPage.locator(".library-card").filter({ hasText: "Classroom submission" });
  await ownCard.getByRole("button", { name: /settings/i }).click();
  const settings = studentPage.locator(".sketch-settings-popup");
  assert.equal(await settings.getByLabel("category", { exact: true }).inputValue(), "exercises");
  await settings.getByLabel("category", { exact: true }).selectOption("");
  await settings.getByRole("button", { name: "Revert Settings" }).click();
  assert.equal(await settings.getByLabel("category", { exact: true }).inputValue(), "exercises");
  await settings.getByLabel("note", { exact: true }).fill("Saved in Browse");
  await settings.getByRole("button", { name: "Save Settings" }).click();
  await settings.waitFor({ state: "hidden" });
  await studentPage.goto(sketchUrl);
  await studentPage.locator("#code-sketch").click();
  assert.equal(await editorForm.getByLabel("category", { exact: true }).inputValue(), "exercises");
  assert.equal(await editorForm.getByLabel("note", { exact: true }).inputValue(), "Saved in Browse");

  await studentPage.goto(`/new-demo?${query}`);
  await studentPage.getByRole("button", { name: "Demo settings", exact: true }).click();
  const demoForm = studentPage.locator(".sketch-metadata-settings");
  await demoForm.getByLabel("name", { exact: true }).fill("Classroom demo");
  await demoForm.getByLabel("category", { exact: true }).selectOption("exercises");
  await demoForm.getByLabel("show in", { exact: true }).selectOption("class");
  await studentPage.getByRole("button", { name: "Save demo settings" }).click();
  await studentPage.waitForURL(/\/demo\/space~/);
  assert.equal(await demoForm.getByLabel("category", { exact: true }).inputValue(), "exercises");
  assert.equal(await demoForm.getByLabel("show in", { exact: true }).inputValue(), "class");
  assert.equal(unexpectedDiscovery, 0);
  assert.equal(failedSession, true);
  assert.equal(failedShowcase, true);
  assert.deepEqual(errors, []);
});
