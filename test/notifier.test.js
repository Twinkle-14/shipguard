const test = require("node:test");
const assert = require("node:assert");
const { createNotifier } = require("../src/notifier");

test("notifier posts events to the webhook", async () => {
  const calls = [];
  const n = createNotifier({ url: "https://n8n.example.com/hook", fetchImpl: async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return {}; } });
  n.notify("deployment.live", { service: "demo" });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].body.event, "deployment.live");
  assert.strictEqual(calls[0].body.service, "demo");
});

test("notifier never throws when n8n is down or not configured", async () => {
  const warnings = [];
  const n = createNotifier({ url: "https://n8n.example.com/hook", fetchImpl: async () => { throw new Error("down"); }, logger: { warn: (m) => warnings.push(m) } });
  assert.doesNotThrow(() => n.notify("x"));
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(warnings.length, 1);
  assert.doesNotThrow(() => createNotifier({ url: "" }).notify("x"));
});
