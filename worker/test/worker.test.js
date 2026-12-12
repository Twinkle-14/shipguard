import test from "node:test";
import assert from "node:assert";
import { handle, pickTarget, bucketFor, resetState, flush } from "../src/index.js";

const env = { SHIPGUARD_URL: "https://sg.test", SHIPGUARD_API_KEY: "k", SERVICE_NAME: "demo" };
const cfg = (over = {}) => ({
  service: "demo",
  stable_url: "https://blue.test",
  canary_url: "https://green.test",
  canary_weight: 10,
  canary_deployment_id: 7,
  ...over,
});
const ctx = () => { const p = []; return { waitUntil: (x) => p.push(x), done: () => Promise.all(p) }; };
const req = (bucket, method = "GET") =>
  new Request("https://site.test/page?x=1", { method, headers: bucket === null ? {} : { cookie: `sg_bucket=${bucket}` } });

function fakeFetch(config, { canaryStatus = 200, canaryThrows = false } = {}) {
  const calls = [];
  const f = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, init });
    if (url.startsWith("https://sg.test/api/config/")) return Response.json(config);
    if (url.includes("/metrics")) return Response.json({ decision: "ok" });
    if (url.startsWith("https://green.test")) {
      if (canaryThrows) throw new Error("down");
      return new Response("green", { status: canaryStatus });
    }
    return new Response("blue", { status: 200 });
  };
  f.calls = calls;
  return f;
}

test("bucket is sticky and canary share follows the weight", () => {
  assert.deepStrictEqual(bucketFor(req(42)), { bucket: 42, isNew: false });
  assert.strictEqual(bucketFor(req(null)).isNew, true);
  assert.strictEqual(pickTarget(cfg(), 5).useCanary, true);
  assert.strictEqual(pickTarget(cfg(), 10).useCanary, false);
  assert.strictEqual(pickTarget(cfg({ canary_weight: 50 }), 10).useCanary, true);
  assert.strictEqual(pickTarget(cfg({ canary_weight: 0, canary_deployment_id: null }), 0).useCanary, false);
});

test("stable visitors go to stable and the path and query are kept", async () => {
  resetState();
  const f = fakeFetch(cfg());
  const res = await handle(req(50), env, ctx(), { fetchImpl: f, now: 1000 });
  assert.strictEqual(await res.text(), "blue");
  assert.strictEqual(res.headers.get("x-shipguard-served"), "stable");
  assert.ok(f.calls.some((c) => c.url === "https://blue.test/page?x=1"));
});

test("canary visitors reach the canary and new visitors get a safe cookie", async () => {
  resetState();
  const f = fakeFetch(cfg());
  const res = await handle(req(3), env, ctx(), { fetchImpl: f, now: 1000 });
  assert.strictEqual(await res.text(), "green");
  assert.strictEqual(res.headers.get("x-shipguard-served"), "canary");

  resetState();
  const res2 = await handle(req(null), env, ctx(), { fetchImpl: fakeFetch(cfg({ canary_weight: 0, canary_deployment_id: null })), now: 1000 });
  const cookie = res2.headers.get("set-cookie");
  assert.match(cookie, /sg_bucket=\d+/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
});

test("a failing canary falls back to stable and the error is counted", async () => {
  resetState();
  const f = fakeFetch(cfg(), { canaryStatus: 500 });
  const c = ctx();
  const res = await handle(req(3), env, c, { fetchImpl: f, now: 1000 });
  assert.strictEqual(await res.text(), "blue");
  assert.strictEqual(res.headers.get("x-shipguard-served"), "stable-fallback");
  await flush(env, f, 1000, true);
  const m = f.calls.find((x) => x.url.includes("/metrics"));
  assert.deepStrictEqual(JSON.parse(m.init.body), { requests: 1, errors: 1 });
  assert.strictEqual(m.init.headers["x-api-key"], "k");
});

test("a canary that is down on a POST returns 502 instead of retrying", async () => {
  resetState();
  const f = fakeFetch(cfg(), { canaryThrows: true });
  const res = await handle(req(3, "POST"), env, ctx(), { fetchImpl: f, now: 1000 });
  assert.strictEqual(res.status, 502);
});

test("metrics are sent in batches after 10 canary requests", async () => {
  resetState();
  const f = fakeFetch(cfg());
  const c = ctx();
  for (let i = 0; i < 10; i++) await handle(req(3), env, c, { fetchImpl: f, now: 1000 });
  await c.done();
  const m = f.calls.filter((x) => x.url.includes("/metrics"));
  assert.strictEqual(m.length, 1);
  assert.deepStrictEqual(JSON.parse(m[0].init.body), { requests: 10, errors: 0 });
});

test("keeps working from the last known config when ShipGuard is down", async () => {
  resetState();
  const good = fakeFetch(cfg({ canary_weight: 0, canary_deployment_id: null }));
  await handle(req(50), env, ctx(), { fetchImpl: good, now: 1000 });
  const bad = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("https://sg.test")) throw new Error("shipguard down");
    return new Response("blue", { status: 200 });
  };
  const res = await handle(req(50), env, ctx(), { fetchImpl: bad, now: 20000 });
  assert.strictEqual(await res.text(), "blue");
});

test("fails safely when there is no config at all or the router is not set up", async () => {
  resetState();
  const down = async () => { throw new Error("down"); };
  assert.strictEqual((await handle(req(5), env, ctx(), { fetchImpl: down, now: 1 })).status, 503);
  assert.strictEqual((await handle(req(5), { SHIPGUARD_URL: "x" }, ctx(), { fetchImpl: down })).status, 503);
});
