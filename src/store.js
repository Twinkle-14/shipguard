const PATCHABLE = new Set([
  "status",
  "canary_weight",
  "approved_by",
  "approved_at",
  "canary_started_at",
  "live_at",
  "rolled_back_at",
  "rollback_reason",
]);

function createStore(pool) {
  const rows = async (text, params = []) => (await pool.query(text, params)).rows;
  const one = async (text, params = []) => (await rows(text, params))[0] || null;

  const store = {
    ping: () => pool.query("SELECT 1"),

    getService: (name) => one("SELECT * FROM services WHERE name = $1", [name]),
    listServices: () => rows("SELECT * FROM services ORDER BY name"),

    async saveService({ name, stable_url, canary_url }) {
      const existing = await store.getService(name);
      if (existing) {
        return one(
          "UPDATE services SET stable_url = $2, canary_url = $3 WHERE name = $1 RETURNING *",
          [name, stable_url, canary_url]
        );
      }
      return one(
        "INSERT INTO services (name, stable_url, canary_url, created_at) VALUES ($1, $2, $3, $4) RETURNING *",
        [name, stable_url, canary_url, new Date()]
      );
    },

    // Blue/green swap: after a release goes live, the old stable becomes the next canary slot
    async swapUrls(name) {
      const s = await store.getService(name);
      return one(
        "UPDATE services SET stable_url = $2, canary_url = $3 WHERE name = $1 RETURNING *",
        [name, s.canary_url, s.stable_url]
      );
    },

    createDeployment: (d) =>
      one(
        `INSERT INTO deployments
          (service, version, commit_sha, commit_time, actor, repo, run_url, status, canary_weight, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9) RETURNING *`,
        [d.service, d.version, d.commit_sha, d.commit_time, d.actor, d.repo, d.run_url, d.status, d.created_at]
      ),

    getDeployment: (id) => one("SELECT * FROM deployments WHERE id = $1", [id]),

    listDeployments({ service, status, limit = 50 } = {}) {
      const where = [];
      const params = [];
      if (service) {
        params.push(service);
        where.push(`service = $${params.length}`);
      }
      if (status) {
        params.push(status);
        where.push(`status = $${params.length}`);
      }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
      return rows(`SELECT * FROM deployments ${clause} ORDER BY id DESC LIMIT ${lim}`, params);
    },

    getCanary: (service) =>
      one("SELECT * FROM deployments WHERE service = $1 AND status = 'canary' ORDER BY id DESC LIMIT 1", [service]),

    latestLive: (service) =>
      one("SELECT * FROM deployments WHERE service = $1 AND status = 'live' ORDER BY id DESC LIMIT 1", [service]),

    // Only changes the row if it is still in one of the expected states (prevents double actions)
    async transition(id, fromStatuses, patch) {
      const keys = Object.keys(patch);
      for (const k of keys) {
        if (!PATCHABLE.has(k)) throw new Error(`cannot patch column ${k}`);
      }
      const sets = keys.map((k, i) => `${k} = $${i + 2}`);
      const froms = fromStatuses.map((_, i) => `$${keys.length + 2 + i}`);
      const params = [id, ...keys.map((k) => patch[k]), ...fromStatuses];
      return one(
        `UPDATE deployments SET ${sets.join(", ")} WHERE id = $1 AND status IN (${froms.join(", ")}) RETURNING *`,
        params
      );
    },

    addMetrics: (id, requests, errors) =>
      one(
        "UPDATE deployments SET requests = requests + $2, errors = errors + $3 WHERE id = $1 AND status = 'canary' RETURNING *",
        [id, requests, errors]
      ),

    addAudit: ({ actor, action, deployment_id = null, detail = "", at }) =>
      one(
        "INSERT INTO audit (at, actor, action, deployment_id, detail) VALUES ($1, $2, $3, $4, $5) RETURNING *",
        [at, actor, action, deployment_id, detail]
      ),

    listAudit: (limit = 100) =>
      rows(`SELECT * FROM audit ORDER BY id DESC LIMIT ${Math.min(Math.max(Number(limit) || 100, 1), 500)}`),

    deploymentsSince(service, since) {
      if (service) {
        return rows("SELECT * FROM deployments WHERE service = $1 AND created_at >= $2 ORDER BY id", [service, since]);
      }
      return rows("SELECT * FROM deployments WHERE created_at >= $1 ORDER BY id", [since]);
    },
  };
  return store;
}

module.exports = { createStore };
