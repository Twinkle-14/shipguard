const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS services (
    id SERIAL PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    stable_url TEXT NOT NULL,
    canary_url TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS deployments (
    id SERIAL PRIMARY KEY,
    service TEXT NOT NULL,
    version TEXT NOT NULL,
    commit_sha TEXT,
    commit_time TIMESTAMPTZ,
    actor TEXT,
    repo TEXT,
    run_url TEXT,
    status TEXT NOT NULL,
    canary_weight INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL,
    approved_by TEXT,
    approved_at TIMESTAMPTZ,
    canary_started_at TIMESTAMPTZ,
    live_at TIMESTAMPTZ,
    rolled_back_at TIMESTAMPTZ,
    rollback_reason TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS audit (
    id SERIAL PRIMARY KEY,
    at TIMESTAMPTZ NOT NULL,
    actor TEXT,
    action TEXT NOT NULL,
    deployment_id INTEGER,
    detail TEXT
  )`,
];

async function createPool(config) {
  if (config.databaseUrl) {
    const { Pool } = require("pg");
    return new Pool({ connectionString: config.databaseUrl, max: 5 });
  }
  if (config.isProduction) {
    throw new Error("DATABASE_URL is required in production");
  }
  let newDb;
  try {
    ({ newDb } = require("pg-mem"));
  } catch {
    throw new Error("Set DATABASE_URL, or run npm install to get the in-memory dev database");
  }
  console.warn("No DATABASE_URL set: using an in-memory database (data is lost on restart)");
  const { Pool } = newDb().adapters.createPg();
  return new Pool();
}

async function migrate(pool) {
  for (const sql of SCHEMA) await pool.query(sql);
}

module.exports = { createPool, migrate };
