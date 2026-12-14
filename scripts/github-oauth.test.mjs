import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/github/[[path]].ts";

const origin = "https://example.test";
const env = { GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "fixture" };
const request = (path, init) => new Request(`${origin}/api/github/${path}`, init);

test("GitHub callback requires the initiating browser and keeps the token out of the page", async t => {
  const start = await onRequest({ request: request("connect"), env });
  const params = new URL(start.headers.get("location")).searchParams;
  assert.equal(params.get("scope"), "gist");
  assert.equal(params.get("redirect_uri"), `${origin}/api/github/callback`);
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const callback = `callback?code=example&state=${params.get("state")}`;
  assert.equal((await onRequest({ request: request(callback), env })).status, 400);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://github.com/login/oauth/access_token");
    const verifier = options.body.get("code_verifier");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    assert.equal(Buffer.from(digest).toString("base64url"), params.get("code_challenge"));
    return Response.json({ scope: "gist", access_token: "mock-grant" });
  });
  const result = await onRequest({ request: request(callback, { headers: { cookie } }), env });
  assert.equal(result.status, 200);
  assert.match(result.headers.get("set-cookie"), /mock-grant;.*HttpOnly; Secure; SameSite=Lax/);
  assert.doesNotMatch(await result.text(), /mock-grant/);
});

test("cross-origin writes are rejected and disconnect clears the session", async () => {
  const denied = await onRequest({ request: request("gists", { method: "POST", headers: { Origin: "https://elsewhere.test" } }), env });
  assert.equal(denied.status, 403);
  const result = await onRequest({ request: request("disconnect", { method: "POST", headers: { Origin: origin } }), env });
  assert.equal(result.status, 204);
  assert.match(result.headers.get("set-cookie"), /Max-Age=0/);
});
