const path = require("node:path");
const express = require("express");
const { requireApiKey, requireAdmin } = require("./src/auth");
const { createDeployService } = require("./src/service");
const { HttpError } = require("./src/errors");
const v = require("./src/validate");

const VERSION = process.env.APP_VERSION || "1.0.0";

function createApp({ store, config, notifier, now }) {
  const app = express();
  const svc = createDeployService({ store, notifier, config, now });
  const apiKey = requireApiKey(config);
  const admin = requireAdmin(config);

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    });
    next();
  });
  app.use(express.json({ limit: "100kb" }));

  // ---- Public ----
  app.get("/health", (req, res) => res.status(200).json({ status: "ok", version: VERSION }));
  app.get("/ready", async (req, res) => {
    await store.ping();
    res.json({ status: "ready" });
  });

  // ---- Machine endpoints (CI and the Cloudflare Worker) ----
  app.get("/api/config/:service", apiKey, async (req, res) => {
    res.json(await svc.getConfig(v.serviceName(req.params.service)));
  });

  app.post("/api/deployments", apiKey, async (req, res) => {
    const b = req.body || {};
    const d = await svc.create(
      {
        service: v.serviceName(b.service),
        version: v.str(b.version, "version", { max: 100 }),
        commit_sha: v.str(b.commit_sha, "commit_sha", { required: false, max: 64 }),
        commit_time: v.optionalDate(b.commit_time, "commit_time"),
        actor: v.str(b.actor, "actor", { required: false, max: 100 }),
        repo: v.str(b.repo, "repo", { required: false, max: 200 }),
        run_url: v.str(b.run_url, "run_url", { required: false, max: 500 }),
      },
      req.actor
    );
    res.status(201).json(d);
  });

  app.post("/api/deployments/:id/metrics", apiKey, async (req, res) => {
    const b = req.body || {};
    const result = await svc.reportMetrics(
      v.idParam(req.params.id),
      v.nonNegInt(b.requests, "requests"),
      v.nonNegInt(b.errors, "errors")
    );
    res.json(result);
  });

  // ---- Human endpoints (dashboard) ----
  app.get("/api/services", admin, async (req, res) => {
    res.json(await store.listServices());
  });

  app.post("/api/services", admin, async (req, res) => {
    const b = req.body || {};
    const s = await svc.registerService(
      {
        name: v.serviceName(b.name, "name"),
        stable_url: v.httpUrl(b.stable_url, "stable_url"),
        canary_url: v.httpUrl(b.canary_url, "canary_url"),
      },
      req.actor
    );
    res.status(201).json(s);
  });

  app.get("/api/deployments", admin, async (req, res) => {
    res.json(
      await store.listDeployments({
        service: req.query.service ? v.serviceName(String(req.query.service)) : undefined,
        status: req.query.status ? v.str(String(req.query.status), "status", { max: 30 }) : undefined,
        limit: req.query.limit,
      })
    );
  });

  app.get("/api/deployments/:id", admin, async (req, res) => {
    const d = await store.getDeployment(v.idParam(req.params.id));
    if (!d) throw new HttpError(404, "deployment not found");
    res.json(d);
  });

  const who = (req) => v.str((req.body || {}).approver, "approver", { required: false, max: 100 }) || req.actor;
  const note = (req, field) => v.str((req.body || {})[field], field, { required: false, max: 300 });

  app.post("/api/deployments/:id/approve", admin, async (req, res) => {
    res.json(await svc.approve(v.idParam(req.params.id), who(req), note(req, "comment")));
  });
  app.post("/api/deployments/:id/reject", admin, async (req, res) => {
    res.json(await svc.reject(v.idParam(req.params.id), who(req), note(req, "reason")));
  });
  app.post("/api/deployments/:id/advance", admin, async (req, res) => {
    res.json(await svc.advance(v.idParam(req.params.id), who(req)));
  });
  app.post("/api/deployments/:id/rollback", admin, async (req, res) => {
    res.json(await svc.rollback(v.idParam(req.params.id), who(req), note(req, "reason") || "manual rollback"));
  });

  app.get("/api/metrics/dora", admin, async (req, res) => {
    const days = req.query.days === undefined ? 30 : Number(req.query.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new HttpError(400, "days must be a whole number from 1 to 365");
    }
    const service = req.query.service ? v.serviceName(String(req.query.service)) : undefined;
    res.json(await svc.dora(service, days));
  });

  app.get("/api/audit", admin, async (req, res) => {
    res.json(await store.listAudit(req.query.limit));
  });

  // ---- Dashboard (static files) ----
  app.use(express.static(path.join(__dirname, "public")));

  app.use("/api", (req, res) => res.status(404).json({ error: "not found" }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) {
      console.error(err);
      return res.status(500).json({ error: "internal error" });
    }
    res.status(status).json({ error: status === 400 && err.type ? "invalid JSON body" : err.message });
  });

  return app;
}

module.exports = { createApp };
