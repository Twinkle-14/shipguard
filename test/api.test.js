const test = require("node:test");
const assert = require("node:assert");
const { setup } = require("./helpers");

test("health is public and dashboard is served with security headers", async () => {
  const t = await setup();
  const h = await t.call("GET", "/health", { auth: "none" });
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.json.status, "ok");
  const page = await t.call("GET", "/", { auth: "none" });
  assert.strictEqual(page.status, 200);
  assert.match(page.text, /ShipGuard/);
  assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
  assert.strictEqual(page.headers.get("x-content-type-options"), "nosniff");
  t.close();
});

test("protected routes reject missing or wrong credentials", async () => {
  const t = await setup();
  assert.strictEqual((await t.call("GET", "/api/services", { auth: "none" })).status, 401);
  assert.strictEqual((await t.call("GET", "/api/services", { auth: "none", headers: { authorization: "Bearer nope" } })).status, 401);
  assert.strictEqual((await t.call("POST", "/api/deployments", { auth: "none", body: {} })).status, 401);
  assert.strictEqual((await t.call("POST", "/api/deployments", { auth: "none", headers: { "x-api-key": "bad" }, body: {} })).status, 401);
  // the CI key must not open human endpoints, and the admin token must not open machine endpoints
  assert.strictEqual((await t.call("GET", "/api/services", { auth: "none", headers: { "x-api-key": "test-api-key" } })).status, 401);
  assert.strictEqual((await t.call("POST", "/api/deployments", { auth: "admin", body: {} })).status, 401);
  t.close();
});

test("routes fail closed when secrets are not configured", async () => {
  const t = await setup({ env: { SHIPGUARD_API_KEY: "", ADMIN_TOKEN: "" } });
  assert.strictEqual((await t.call("GET", "/api/services", { auth: "none", headers: { authorization: "Bearer " } })).status, 503);
  assert.strictEqual((await t.call("POST", "/api/deployments", { auth: "none", headers: { "x-api-key": "" }, body: {} })).status, 503);
  t.close();
});

test("input is validated", async () => {
  const t = await setup();
  assert.strictEqual((await t.call("POST", "/api/services", { body: { name: "Bad Name!", stable_url: "https://a.com", canary_url: "https://b.com" } })).status, 400);
  assert.strictEqual((await t.call("POST", "/api/services", { body: { name: "ok", stable_url: "javascript:alert(1)", canary_url: "https://b.com" } })).status, 400);
  await t.registerService();
  assert.strictEqual((await t.createDeployment({ version: "" })).status, 400);
  assert.strictEqual((await t.createDeployment({ service: "nope" })).status, 404);
  assert.strictEqual((await t.call("GET", "/api/deployments/abc")).status, 400);
  assert.strictEqual((await t.call("GET", "/api/deployments/999")).status, 404);
  assert.strictEqual((await t.call("GET", "/api/metrics/dora?days=0")).status, 400);
  assert.strictEqual((await t.call("GET", "/api/nothing")).status, 404);
  t.close();
});

test("service config reflects the running canary", async () => {
  const t = await setup();
  await t.registerService();
  let c = await t.call("GET", "/api/config/demo", { auth: "key" });
  assert.strictEqual(c.json.canary_weight, 0);
  const d = (await t.createDeployment()).json;
  await t.call("POST", `/api/deployments/${d.id}/approve`);
  c = await t.call("GET", "/api/config/demo", { auth: "key" });
  assert.strictEqual(c.json.canary_weight, 10);
  assert.strictEqual(c.json.canary_deployment_id, d.id);
  t.close();
});
