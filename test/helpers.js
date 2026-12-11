const { newDb } = require("pg-mem");
const { loadConfig } = require("../src/config");
const { createStore } = require("../src/store");
const { migrate } = require("../src/db");
const { createApp } = require("../app");

const API_KEY = "test-api-key";
const ADMIN = "test-admin-token";

async function setup({ env = {}, fetchLog } = {}) {
  const { Pool } = newDb().adapters.createPg();
  const pool = new Pool();
  await migrate(pool);
  const config = loadConfig({ SHIPGUARD_API_KEY: API_KEY, ADMIN_TOKEN: ADMIN, ...env });
  const events = [];
  const notifier = { notify: (event, payload) => events.push({ event, ...payload }) };
  let clock = new Date("2026-01-01T00:00:00Z").getTime();
  const now = () => new Date(clock);
  const tick = (ms) => { clock += ms; };
  const app = createApp({ store: createStore(pool), config, notifier, now });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { body, auth = "admin", headers = {} } = {}) {
    const h = { "content-type": "application/json", ...headers };
    if (auth === "admin") h.authorization = `Bearer ${ADMIN}`;
    if (auth === "key") h["x-api-key"] = API_KEY;
    const res = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html etc */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function registerService() {
    return call("POST", "/api/services", {
      body: { name: "demo", stable_url: "https://blue.example.com", canary_url: "https://green.example.com" },
    });
  }

  async function createDeployment(extra = {}) {
    return call("POST", "/api/deployments", {
      auth: "key",
      body: { service: "demo", version: "1.0.1", commit_sha: "abc1234", commit_time: "2025-12-31T23:00:00Z", actor: "twinkle", ...extra },
    });
  }

  return { call, registerService, createDeployment, events, tick, close: () => server.close(), pool };
}

module.exports = { setup, API_KEY, ADMIN };
