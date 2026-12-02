import { site } from "./site-config.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { chromium, firefox, webkit, request } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:3002").origin;
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const credentials = JSON.parse((await readFile(process.env.TEST_CREDENTIALS ?? "playwright/.auth/demo-local-user.json", "utf8")).replace(/^\uFEFF/, ""));
const output = process.env.DEMO_RELIABILITY_OUTPUT ?? "playwright/.auth/demo-reliability";
await mkdir(output, { recursive: true });
const admin = await request.newContext({ baseURL: base });
const fixtures = { demos: [], sketches: [], users: [] }, checks = [], failures = [], errors = [], cleanupErrors = [], requestFailures = [];
const runId = randomUUID().slice(0, 8);
async function json(client, path, method = "GET", data, status = 200) {
  const response = await client.fetch(new URL(path, base).href, { method, data });
  const result = await response.json();
  assert.equal(response.status(), status, `${method} ${path}: ${JSON.stringify(result)}`);
  return result;
}
const check = (name, condition = true) => { assert.ok(condition, name); checks.push(name); console.log(`PASS ${name}`); };
await json(admin, "/api/auth/login", "POST", credentials);
const { sections } = await json(admin, "/api/sections");
assert.ok(sections.length >= 2, "Local compatibility tests need two existing sections");
const browserTypes = { chromium, firefox, webkit };
try {
  for (const name of (process.env.DEMO_TEST_BROWSERS ?? "chromium,firefox,webkit").split(",")) {
    const browser = await browserTypes[name].launch({ headless: true });
    const contexts = [];
    const people = [];
    let activeScenario = "setup";
    const scenario = async (label, action) => {
      console.log(`\nRUN ${name}: ${label}`);
      activeScenario = label;
      try { await action(); }
      catch (error) { failures.push({ browser: name, scenario: label, error: error.stack }); console.error(error.stack); }
    };
    const login = async user => {
      const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 1000 } });
      contexts.push(context);
      context.on("page", page => {
        page.on("pageerror", error => errors.push({ browser: name, scenario: activeScenario, url: page.url(), error: error.stack || `${error.name}: ${error.message}` }));
        page.on("requestfailed", request => requestFailures.push({ browser: name, scenario: activeScenario, path: new URL(request.url()).pathname, type: request.resourceType(), failure: request.failure()?.errorText }));
      });
      const page = await context.newPage();
      await page.goto(`${base}/login?return=%2Fbrowse`);
      await page.locator("#account-username").fill(user.username);
      await page.locator("#account-password").fill(user.password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL("**/browse");
      page.on("dialog", dialog => dialog.accept());
      return { context, page, api: context.request, ...user };
    };
    const open = async (person, demo) => {
      await person.page.goto(`${base}/demo/${demo.shortId ?? demo.id}`);
      await person.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
      await person.page.locator("#loading-overlay").waitFor({ state: "hidden" });
    };
    const save = async person => {
      const response = person.page.waitForResponse(response => response.request().method() === "PATCH" && /\/api\/demos\/[^/]+$/.test(new URL(response.url()).pathname));
      await person.page.locator("#demo-save").click();
      const result = await response;
      assert.equal(result.status(), 200, await result.text());
      await person.page.locator(".demo-status").filter({ hasText: "Demo saved" }).waitFor();
      return (await result.json()).demo;
    };
    const createDemo = async (person, title, changes = {}) => {
      const { demo } = await json(person.api, "/api/demos", "POST", { title }, 201);
      fixtures.demos.push(demo.id);
      return (await json(person.api, `/api/demos/${demo.id}`, "PATCH", changes)).demo;
    };
    const browse = async person => {
      const [response] = await Promise.all([
        person.page.waitForResponse(response => new URL(response.url()).pathname === "/api/demos" && response.request().method() === "GET"),
        person.page.goto(`${base}/browse?list=demos`),
      ]);
      await person.page.waitForFunction(() => document.querySelector("#library-status") && !/Loading/.test(document.querySelector("#library-status").textContent));
      return (await response.json()).demos;
    };
    try {
      for (const [index, label] of ["alice", "bob", "cara"].entries()) {
        const user = { username: `demo-${runId}-${name}-${label}`, password: `Student-${randomUUID()}` };
        const created = await json(admin, "/api/admin/users", "POST", { ...user, role: "admin", displayName: label, sectionId: null }, 201);
        const id = created.id ?? created.user?.id;
        assert.ok(id); fixtures.users.push(id);
        await json(admin, `/api/admin/users/${id}`, "PATCH", { role: "student", sectionId: sections[index === 2 ? 1 : 0].id });
        people.push(await login(user));
      }
      const [alice, bob, cara] = people;
      const { sketch } = await json(alice.api, "/api/sketches", "POST", { title: `Student source ${runId} ${name}`, shader: "uniform float u_amount; void main(){fragColor=vec4(u_amount,0.0,0.0,1.0);}", tweaks: { baseline: {} }, isDraft: false }, 201);
      fixtures.sketches.push(sketch.id);
      const clip = () => ({ id: randomUUID(), sketchId: sketch.id, duration: 2 });
      await scenario("student creation and discovery permissions", async () => {
        await browse(alice);
        check(`${name}: students can see the Create Demo button`, await alice.page.locator("#browse-new-demo").isVisible());
        await alice.page.locator("#browse-new-demo").click();
        await alice.page.waitForURL("**/demo/*");
        const shortId = new URL(alice.page.url()).pathname.split("/").pop();
        const { demo } = await json(alice.api, `/api/demos/${shortId}`); fixtures.demos.push(demo.id);
        await alice.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        await alice.page.locator("#code-sketch-view").getByLabel("name", { exact: true }).fill(`Student draft ${runId} ${name}`);
        await alice.page.getByRole("button", { name: "+ Add sketch", exact: true }).click();
        await alice.page.frameLocator(".demo-picker iframe").locator(`a[href="/sketch/${sketch.shortId}"] .library-card-title`).click();
        await alice.page.locator(".demo-picker").waitFor({ state: "detached" });
        const saved = await save(alice);
        check(`${name}: a real student creates and saves a demo through the GUI`, saved.items[0].sketchId === sketch.id);
        const classDemo = await createDemo(alice, `Class demo ${runId}`, { visibility: "class", items: [clip()] });
        const crossClass = await createDemo(cara, `Other section demo ${runId}`, { visibility: "class", items: [clip()] });
        const teacherDemo = await createDemo({ api: admin }, `Teacher demo ${runId}`, { visibility: "professor", items: [clip()] });
        for (const [person, shouldSeeClass] of [[bob, true], [cara, false]]) {
          await browse(person);
          const listed = (await json(person.api, "/api/demos")).demos;
          check(`${name}: ${person.username.endsWith("bob") ? "classmate" : "other section"} cannot discover another student's private demo`, !listed.some(item => item.id === demo.id) && await person.page.locator(`a[href="/demo/${demo.shortId}"]`).count() === 0);
          check(`${name}: class visibility follows section membership`, listed.some(item => item.id === classDemo.id) === shouldSeeClass && listed.some(item => item.id === teacherDemo.id));
        }
        const mine = (await json(alice.api, "/api/demos")).demos;
        check(`${name}: owner sees their private demo but not another section's showcase`, mine.some(item => item.id === demo.id) && !mine.some(item => item.id === crossClass.id));
        await open(bob, saved);
        check(`${name}: a logged-in classmate can view a private demo by direct link, matching sketches`, await bob.page.locator("#demo-save").isHidden());
        await json(bob.api, `/api/demos/${demo.id}`, "PATCH", { items: [] }, 403);
        await json(bob.api, `/api/demos/${demo.id}/public-link`, "POST", undefined, 403);
        await json(bob.api, `/api/demos/${demo.id}`, "DELETE", undefined, 403);
        check(`${name}: viewers cannot save, share publicly or delete someone else's demo`);
        await json(alice.api, `/api/demos/${demo.id}`, "PATCH", { editableBy: "everyone" });
        await open(bob, saved);
        await bob.page.locator(".demo-clip").first().focus(); await bob.page.keyboard.press("Enter");
        const duration = bob.page.locator('.demo-slot input[type=number]:not([data-demo-fade])');
        await duration.fill("3"); await duration.blur();
        const edited = await save(bob);
        check(`${name}: anyone-editable demos accept another student's content edits`, edited.items[0].duration === 3);
        await json(bob.api, `/api/demos/${demo.id}`, "PATCH", { editableBy: "only_me" }, 403);
        check(`${name}: content editors cannot change the owner's permissions`);
        await json(alice.api, `/api/demos/${demo.id}`, "PATCH", { visibility: "professor" }, 403);
        check(`${name}: students cannot publish to the teacher list`);
        await alice.page.screenshot({ path: `${output}/${name}-student-demo.png`, fullPage: true });
      });
      await scenario("unsaved work recovery after failed save and reload", async () => {
        const demo = await createDemo(alice, `Recovery ${runId}`, { items: [clip()] });
        await open(alice, demo);
        await alice.page.locator("#code-sketch-view").getByLabel("name", { exact: true }).fill(`Recovered title ${name}`);
        await alice.page.locator("#timecontrols-seek").fill("1");
        await alice.page.getByLabel("u_amount", { exact: true }).fill("0.75");
        await alice.page.locator(".demo-status").filter({ hasText: "Keyframe recorded" }).waitFor();
        await alice.page.route(`**/api/demos/${demo.id}`, route => route.request().method() === "PATCH" ? route.abort("failed") : route.fallback());
        await alice.page.locator("#demo-save").click();
        await alice.page.waitForFunction(() => !document.querySelector("#demo-save").disabled);
        await alice.page.unroute(`**/api/demos/${demo.id}`);
        await alice.page.reload();
        await alice.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        check(`${name}: failed-save keyframes survive reload as an unsaved draft`, await alice.page.locator(".demo-keyframe").count() === 2 && await alice.page.locator("#demo-save").isEnabled());
        const saved = await save(alice);
        check(`${name}: recovered work saves completely`, saved.title === `Recovered title ${name}` && saved.items[0].keyframes["Uniforms / u_amount"].some(frame => frame.value === 0.75));
        await alice.page.locator(".demo-clip").first().focus(); await alice.page.keyboard.press("Enter");
        const duration = alice.page.locator('.demo-slot input[type=number]:not([data-demo-fade])');
        await duration.fill("0.1"); await duration.blur();
        await alice.page.reload();
        await alice.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        await alice.page.locator(".demo-clip").first().focus(); await alice.page.keyboard.press("Enter");
        check(`${name}: invalid numeric drafts survive reload without corrupting saved content`, await duration.inputValue() === "0.1" && (await json(alice.api, `/api/demos/${demo.id}`)).demo.items[0].duration === 2);
        await duration.fill("2"); await duration.blur();
        check(`${name}: correcting a recovered invalid draft restores clean state`, await alice.page.locator("#demo-save").isDisabled());
      });
      await scenario("stale tab cannot overwrite a newer save", async () => {
        const demo = await createDemo(alice, `Concurrent ${runId}`, { items: [clip()], editableBy: "everyone" });
        await open(alice, demo); await open(bob, demo);
        await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Alice's saved work");
        await save(alice);
        await bob.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Bob's independent draft");
        const response = bob.page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith(`/api/demos/${demo.id}`));
        await bob.page.locator("#demo-save").click();
        assert.equal((await response).status(), 409, "Stale saves must be rejected without discarding either draft");
        const stored = (await json(alice.api, `/api/demos/${demo.id}`)).demo;
        check(`${name}: stale tab cannot overwrite the newer student's save`, stored.note === "Alice's saved work" && await bob.page.locator("#demo-save").isEnabled());
        await bob.page.reload();
        const recovery = bob.page.locator("dialog[data-demo-recovery]");
        await recovery.waitFor();
        const downloaded = bob.page.waitForEvent("download");
        await recovery.getByRole("button", { name: "Download my draft", exact: true }).click();
        const draft = await downloaded;
        const draftPath = `${output}/${name}-conflict-draft.json`;
        await draft.saveAs(draftPath);
        check(`${name}: conflicted work remains downloadable after reload`, JSON.parse(await readFile(draftPath, "utf8")).draft.note === "Bob's independent draft");
        await recovery.getByRole("button", { name: "Use saved version", exact: true }).click();
        await bob.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        check(`${name}: choosing saved version loads the other user's work without overwriting it`, await bob.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).inputValue() === "Alice's saved work");
      });
      await scenario("student class links and anonymous public links", async () => {
        const demo = await createDemo(alice, `Share ${runId}`, { items: [clip()] });
        await open(alice, demo);
        const make = alice.page.getByRole("button", { name: "MAKE PUBLIC LINK", exact: true });
        const [created] = await Promise.all([
          alice.page.waitForResponse(response => response.url().endsWith(`/api/demos/${demo.id}/public-link`) && response.request().method() === "POST"),
          make.click(),
        ]);
        const link = (await created.json()).publicLink;
        const token = new URL(link, base).searchParams.get("public");
        check(`${name}: a student can create their own public link`, !!token);
        const guestContext = await browser.newContext({ baseURL: base }); contexts.push(guestContext);
        const guest = await guestContext.newPage();
        guest.on("pageerror", error => errors.push({ browser: name, scenario: activeScenario, url: guest.url(), error: error.stack || error.message }));
        await guest.goto(`${base}/demo/${demo.shortId}`);
        await guest.waitForURL("**/login?return=**");
        await guest.waitForLoadState("networkidle");
        check(`${name}: anonymous viewers need a public token rather than a class link`);
        await guest.goto(`${base}${link}`);
        await guest.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        check(`${name}: an anonymous guest can play the shared student's demo`, await guest.locator(".demo-clip").count() === 1 && await guest.locator("#demo-save").isHidden());
        await guest.getByRole("button", { name: "Play demo", exact: true }).click();
        await guest.waitForFunction(() => parseFloat(document.querySelector("#demo-panel .tl-time").textContent) > 0.1);
        await guest.getByRole("button", { name: "Pause demo", exact: true }).click();
        const publicSource = await json(guestContext.request, `/api/public-demos/${token}/sketches/${sketch.id}`);
        check(`${name}: public playback grants read-only access to the referenced sketch`, !publicSource.sketch.editable && !publicSource.sketch.manageable && publicSource.sketch.shader.includes("u_amount"));
        await json(guestContext.request, `/api/public-demos/${token}/sketches/${randomUUID()}`, "GET", undefined, 404);
        await json(guestContext.request, `/api/public-demos/${token}`, "PATCH", { items: [] }, 405);
        await json(guestContext.request, `/api/demos/${demo.id}`, "GET", undefined, 401);
        check(`${name}: anonymous demo links grant no edit or unrelated-source access`);
        await alice.page.getByRole("button", { name: "REMOVE PUBLIC LINK", exact: true }).click();
        await json(guestContext.request, `/api/public-demos/${token}`, "GET", undefined, 404);
        await guest.reload(); await guest.getByRole("alert").filter({ hasText: "Demo not found" }).waitFor();
        check(`${name}: public-link revocation takes effect for anonymous browsers`);
        check(`${name}: a revoked public link does not break class sharing`, (await json(bob.api, `/api/demos/${demo.id}`)).demo.id === demo.id);
      });
      await scenario("independent drafts in two tabs and permission revocation", async () => {
        const demo = await createDemo(alice, `Two tabs ${runId}`, { items: [clip()], editableBy: "everyone" });
        await open(alice, demo);
        const second = await alice.context.newPage(); second.on("dialog", dialog => dialog.accept());
        const tab = { ...alice, page: second };
        await open(tab, demo);
        await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("First tab draft");
        await second.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Second tab draft");
        await save(alice);
        await second.reload();
        await second.locator("dialog[data-demo-recovery]").waitFor();
        const downloaded = second.waitForEvent("download");
        await second.getByRole("button", { name: "Download my draft", exact: true }).click();
        const path = `${output}/${name}-second-tab.json`; await (await downloaded).saveAs(path);
        check(`${name}: saving one tab cannot erase another tab's recovery copy`, JSON.parse(await readFile(path, "utf8")).draft.note === "Second tab draft");
        await second.getByRole("button", { name: "Use saved version", exact: true }).click();
        await second.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        await open(bob, demo);
        await bob.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Draft before permission change");
        await json(alice.api, `/api/demos/${demo.id}`, "PATCH", { editableBy: "only_me" });
        const [denied] = await Promise.all([
          bob.page.waitForResponse(response => response.url().endsWith(`/api/demos/${demo.id}`) && response.request().method() === "PATCH"),
          bob.page.locator("#demo-save").click(),
        ]);
        await bob.page.waitForFunction(() => !document.querySelector("#demo-save").disabled);
        check(`${name}: revoked edit permission prevents saving without discarding the draft`, denied.status() === 403 && await bob.page.locator("#demo-save").isEnabled());
        await bob.page.reload();
        const recovery = bob.page.locator("dialog[data-demo-recovery]"); await recovery.waitFor();
        check(`${name}: a read-only former editor can recover their local work`, await recovery.getByRole("button", { name: "Download my draft", exact: true }).isVisible() && await recovery.getByRole("button", { name: "Restore my draft", exact: true }).isHidden());
        await recovery.getByRole("button", { name: "Use saved version", exact: true }).click();
        await bob.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
      });
      await scenario("server saved but its acknowledgement was lost", async () => {
        const demo = await createDemo(alice, `Lost response ${runId}`, { items: [clip()] });
        await open(alice, demo);
        await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Saved despite the lost response");
        await alice.page.route(`**/api/demos/${demo.id}`, async route => {
          if (route.request().method() !== "PATCH") return route.fallback();
          const result = await route.fetch(); assert.equal(result.status(), 200);
          await route.abort("failed");
        });
        await alice.page.locator("#demo-save").click();
        await alice.page.waitForFunction(() => !document.querySelector("#demo-save").disabled);
        await alice.page.unroute(`**/api/demos/${demo.id}`);
        await alice.page.reload();
        await alice.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        check(`${name}: lost save acknowledgement reconciles with the server without duplicating or losing work`, await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).inputValue() === "Saved despite the lost response" && await alice.page.locator("#demo-save").isDisabled());
      });
      await scenario("session expiry and offline save recovery", async () => {
        const demo = await createDemo(alice, `Session recovery ${runId}`, { items: [clip()] });
        await open(alice, demo);
        await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Work made before logout");
        await json(alice.api, "/api/auth/logout", "POST");
        const [denied] = await Promise.all([
          alice.page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith(`/api/demos/${demo.id}`)),
          alice.page.locator("#demo-save").click(),
        ]);
        await alice.page.waitForFunction(() => !document.querySelector("#demo-save").disabled);
        check(`${name}: an expired session leaves the local draft intact`, denied.status() === 401 && await alice.page.locator("#demo-save").isEnabled());
        await alice.page.reload(); await alice.page.waitForURL("**/login?return=**");
        await alice.page.locator("#account-username").fill(alice.username);
        await alice.page.locator("#account-password").fill(alice.password);
        await alice.page.getByRole("button", { name: "Sign in", exact: true }).click();
        await alice.page.waitForURL("**/demo/*");
        await alice.page.locator("dialog[data-demo-recovery]").waitFor();
        await alice.page.getByRole("button", { name: "Restore my draft", exact: true }).click();
        await alice.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        check(`${name}: signing in again recovers the same student's draft`, await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).inputValue() === "Work made before logout");
        await save(alice);
        await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Work saved after reconnecting");
        await alice.context.setOffline(true);
        await alice.page.locator("#demo-save").click();
        await alice.page.waitForFunction(() => !document.querySelector("#demo-save").disabled);
        await alice.context.setOffline(false);
        await alice.page.reload();
        await alice.page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
        check(`${name}: an offline save survives reconnect and reload`, await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).inputValue() === "Work saved after reconnecting" && await alice.page.locator("#demo-save").isEnabled());
        await save(alice);
      });
      await scenario("storage failure does not prevent saving", async () => {
        const demo = await createDemo(alice, `Storage failure ${runId}`, { items: [clip()] });
        await open(alice, demo);
        await alice.page.evaluate((draftPrefix) => {
          const original = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key.startsWith(draftPrefix)) throw new DOMException("Test storage quota", "QuotaExceededError");
            return original.call(this, key, value);
          };
        }, `${site.slug}_demo_draft:`);
        await alice.page.locator("#code-sketch-view").getByLabel("note", { exact: true }).fill("Still save to server");
        check(`${name}: storage quota failure is reported without crashing or losing the in-memory draft`, await alice.page.locator(".demo-status").textContent() === "Local recovery storage is unavailable. Save your demo before leaving this page." && await alice.page.locator("#demo-save").isEnabled());
        const saved = await save(alice);
        check(`${name}: server saving remains available when local storage fails`, saved.note === "Still save to server");
      });
    } finally {
      await Promise.allSettled(contexts.map(context => context.setOffline(false)));
      for (const person of people) {
        try {
          await json(person.api, "/api/auth/login", "POST", { username: person.username, password: person.password });
          const { demos } = await json(person.api, "/api/demos");
          for (const demo of demos.filter(demo => demo.owned)) if (!fixtures.demos.includes(demo.id)) fixtures.demos.push(demo.id);
        } catch (error) { cleanupErrors.push({ phase: "collect", username: person.username, error: error.message }); }
      }
      await Promise.allSettled(contexts.map(context => context.close()));
      await browser.close();
    }
  }
} finally {
  for (const [kind, path] of [["demos", "demos"], ["sketches", "sketches"], ["users", "admin/users"]]) {
    for (const id of fixtures[kind]) {
      const result = await admin.delete(`/api/${path}/${id}`);
      if (![200, 404].includes(result.status())) cleanupErrors.push({ path, id, status: result.status(), body: await result.text() });
    }
  }
  await writeFile(`${output}/report.json`, JSON.stringify({ runId, base, checks, failures, errors, requestFailures, cleanupErrors }, null, 2));
  await admin.dispose();
}
console.log(`${checks.length} checks; ${failures.length} failures; ${errors.length} browser errors; ${cleanupErrors.length} cleanup errors`);
if (failures.length || errors.length || cleanupErrors.length) process.exitCode = 1;
