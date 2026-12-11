const test = require("node:test");
const assert = require("node:assert");
const { setup } = require("./helpers");

test("full release: approval gate, canary steps, live, URL swap", async () => {
  const t = await setup();
  await t.registerService();

  const created = await t.createDeployment();
  assert.strictEqual(created.status, 201);
  const id = created.json.id;
  assert.strictEqual(created.json.status, "pending_approval");

  // cannot skip the approval gate
  assert.strictEqual((await t.call("POST", `/api/deployments/${id}/advance`)).status, 409);

  const approved = await t.call("POST", `/api/deployments/${id}/approve`, { body: { approver: "twinkle", comment: "looks good" } });
  assert.strictEqual(approved.json.status, "canary");
  assert.strictEqual(approved.json.canary_weight, 10);
  assert.strictEqual(approved.json.approved_by, "twinkle");

  // double approve is blocked
  assert.strictEqual((await t.call("POST", `/api/deployments/${id}/approve`)).status, 409);

  const step2 = await t.call("POST", `/api/deployments/${id}/advance`);
  assert.strictEqual(step2.json.canary_weight, 50);
  const step3 = await t.call("POST", `/api/deployments/${id}/advance`);
  assert.strictEqual(step3.json.status, "live");
  assert.strictEqual(step3.json.canary_weight, 100);

  // blue/green swap happened
  const cfg = await t.call("GET", "/api/config/demo", { auth: "key" });
  assert.strictEqual(cfg.json.stable_url, "https://green.example.com");
  assert.strictEqual(cfg.json.canary_url, "https://blue.example.com");

  const names = t.events.map((e) => e.event);
  assert.deepStrictEqual(names, [
    "deployment.pending_approval",
    "deployment.canary_started",
    "deployment.advanced",
    "deployment.live",
  ]);
  t.close();
});

test("only one canary per service at a time", async () => {
  const t = await setup();
  await t.registerService();
  const a = (await t.createDeployment({ version: "1.0.1" })).json;
  const b = (await t.createDeployment({ version: "1.0.2" })).json;
  assert.strictEqual((await t.call("POST", `/api/deployments/${a.id}/approve`)).status, 200);
  assert.strictEqual((await t.call("POST", `/api/deployments/${b.id}/approve`)).status, 409);
  t.close();
});

test("reject stops a release before it ships", async () => {
  const t = await setup();
  await t.registerService();
  const d = (await t.createDeployment()).json;
  const r = await t.call("POST", `/api/deployments/${d.id}/reject`, { body: { reason: "not ready" } });
  assert.strictEqual(r.json.status, "rejected");
  assert.strictEqual((await t.call("POST", `/api/deployments/${d.id}/approve`)).status, 409);
  t.close();
});

test("manual rollback of a canary", async () => {
  const t = await setup();
  await t.registerService();
  const d = (await t.createDeployment()).json;
  await t.call("POST", `/api/deployments/${d.id}/approve`);
  const rb = await t.call("POST", `/api/deployments/${d.id}/rollback`, { body: { reason: "looks wrong" } });
  assert.strictEqual(rb.json.status, "rolled_back");
  assert.strictEqual(rb.json.canary_weight, 0);
  assert.strictEqual(rb.json.rollback_reason, "looks wrong");
  assert.strictEqual((await t.call("POST", `/api/deployments/${d.id}/rollback`)).status, 409);
  t.close();
});

test("rolling back a live release swaps traffic back", async () => {
  const t = await setup();
  await t.registerService();
  const d = (await t.createDeployment()).json;
  await t.call("POST", `/api/deployments/${d.id}/approve`);
  await t.call("POST", `/api/deployments/${d.id}/advance`);
  await t.call("POST", `/api/deployments/${d.id}/advance`);
  const rb = await t.call("POST", `/api/deployments/${d.id}/rollback`, { body: { reason: "bug found later" } });
  assert.strictEqual(rb.json.status, "rolled_back");
  const cfg = await t.call("GET", "/api/config/demo", { auth: "key" });
  assert.strictEqual(cfg.json.stable_url, "https://blue.example.com");
  t.close();
});

test("auto-rollback when the canary error rate is too high", async () => {
  const t = await setup();
  await t.registerService();
  const d = (await t.createDeployment()).json;
  await t.call("POST", `/api/deployments/${d.id}/approve`);

  // metrics only accepted for a running canary
  const other = (await t.createDeployment({ version: "1.0.2" })).json;
  assert.strictEqual((await t.call("POST", `/api/deployments/${other.id}/metrics`, { auth: "key", body: { requests: 5, errors: 0 } })).status, 409);

  // not enough traffic yet, so no decision even with errors
  let r = await t.call("POST", `/api/deployments/${d.id}/metrics`, { auth: "key", body: { requests: 10, errors: 6 } });
  assert.strictEqual(r.json.decision, "ok");

  // enough traffic and 40% errors -> rolled back automatically
  r = await t.call("POST", `/api/deployments/${d.id}/metrics`, { auth: "key", body: { requests: 20, errors: 6 } });
  assert.strictEqual(r.json.decision, "rolled_back");
  assert.strictEqual(r.json.deployment.status, "rolled_back");
  assert.match(r.json.deployment.rollback_reason, /auto-rollback/);
  assert.ok(t.events.some((e) => e.event === "deployment.rolled_back"));

  // a healthy canary is left alone
  await t.call("POST", `/api/deployments/${other.id}/approve`);
  r = await t.call("POST", `/api/deployments/${other.id}/metrics`, { auth: "key", body: { requests: 100, errors: 1 } });
  assert.strictEqual(r.json.decision, "ok");

  // bad numbers rejected
  assert.strictEqual((await t.call("POST", `/api/deployments/${other.id}/metrics`, { auth: "key", body: { requests: 1, errors: 5 } })).status, 400);
  assert.strictEqual((await t.call("POST", `/api/deployments/${other.id}/metrics`, { auth: "key", body: { requests: -1, errors: 0 } })).status, 400);
  t.close();
});

test("DORA metrics and audit log", async () => {
  const t = await setup();
  await t.registerService();

  // release 1 goes live: commit at 23:00 Dec 31, live at 00:30 -> 90 minutes lead time
  const a = (await t.createDeployment()).json;
  t.tick(0);
  await t.call("POST", `/api/deployments/${a.id}/approve`);
  t.tick(30 * 60 * 1000);
  await t.call("POST", `/api/deployments/${a.id}/advance`);
  await t.call("POST", `/api/deployments/${a.id}/advance`);

  // release 2 is rolled back 10 minutes after the canary started
  const b = (await t.createDeployment({ version: "1.0.2" })).json;
  await t.call("POST", `/api/deployments/${b.id}/approve`);
  t.tick(10 * 60 * 1000);
  await t.call("POST", `/api/deployments/${b.id}/rollback`, { body: { reason: "bad" } });

  const m = (await t.call("GET", "/api/metrics/dora?days=30")).json;
  assert.strictEqual(m.successful, 1);
  assert.strictEqual(m.rolled_back, 1);
  assert.strictEqual(m.change_failure_rate, 0.5);
  assert.strictEqual(m.lead_time_minutes, 90);
  assert.strictEqual(m.mean_time_to_recovery_minutes, 10);
  assert.strictEqual(m.deployment_frequency_per_day, 0.03);

  const audit = (await t.call("GET", "/api/audit")).json;
  const actions = audit.map((x) => x.action);
  assert.ok(actions.includes("deployment.approved"));
  assert.ok(actions.includes("deployment.live"));
  assert.ok(actions.includes("deployment.rolled_back"));
  t.close();
});
