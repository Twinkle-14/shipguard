const { HttpError } = require("./errors");
const { computeDora } = require("./dora");

function summary(d) {
  return {
    deployment_id: d.id,
    service: d.service,
    version: d.version,
    commit_sha: d.commit_sha,
    status: d.status,
    canary_weight: d.canary_weight,
    actor: d.actor,
    run_url: d.run_url,
    reason: d.rollback_reason || undefined,
  };
}

// All the release rules live here: approval gate, canary steps, rollback, auto-rollback.
function createDeployService({ store, notifier, config, now = () => new Date() }) {
  const steps = config.canarySteps;

  async function mustGet(id) {
    const d = await store.getDeployment(id);
    if (!d) throw new HttpError(404, "deployment not found");
    return d;
  }

  const audit = (actor, action, d, detail = "") =>
    store.addAudit({ actor, action, deployment_id: d ? d.id : null, detail, at: now() });

  async function rollback(id, actor, reason) {
    const d = await mustGet(id);
    const t = now();
    let updated;

    if (d.status === "canary") {
      updated = await store.transition(id, ["canary"], {
        status: "rolled_back",
        canary_weight: 0,
        rolled_back_at: t,
        rollback_reason: reason,
      });
    } else if (d.status === "live") {
      const latest = await store.latestLive(d.service);
      if (!latest || latest.id !== d.id) {
        throw new HttpError(409, "only the most recent live release can be rolled back");
      }
      if (await store.getCanary(d.service)) {
        throw new HttpError(409, "finish or roll back the running canary first");
      }
      updated = await store.transition(id, ["live"], {
        status: "rolled_back",
        canary_weight: 0,
        rolled_back_at: t,
        rollback_reason: reason,
      });
      if (updated) await store.swapUrls(d.service); // traffic goes back to the previous version
    } else {
      throw new HttpError(409, `cannot roll back a deployment in status ${d.status}`);
    }

    if (!updated) throw new HttpError(409, "deployment changed state, refresh and try again");
    await audit(actor, "deployment.rolled_back", updated, reason);
    notifier.notify("deployment.rolled_back", summary(updated));
    return updated;
  }

  return {
    async registerService({ name, stable_url, canary_url }, actor) {
      const s = await store.saveService({ name, stable_url, canary_url });
      await audit(actor, "service.saved", null, name);
      return s;
    },

    async getConfig(serviceName) {
      const s = await store.getService(serviceName);
      if (!s) throw new HttpError(404, "service not found");
      const canary = await store.getCanary(serviceName);
      return {
        service: s.name,
        stable_url: s.stable_url,
        canary_url: s.canary_url,
        canary_weight: canary ? canary.canary_weight : 0,
        canary_deployment_id: canary ? canary.id : null,
      };
    },

    async create(input, actor) {
      if (!(await store.getService(input.service))) {
        throw new HttpError(404, "service is not registered");
      }
      const d = await store.createDeployment({ ...input, status: "pending_approval", created_at: now() });
      await audit(actor, "deployment.created", d, `${d.version} ${d.commit_sha || ""}`.trim());
      notifier.notify("deployment.pending_approval", summary(d));
      return d;
    },

    async approve(id, approver, comment) {
      const d = await mustGet(id);
      if (d.status !== "pending_approval") {
        throw new HttpError(409, `cannot approve a deployment in status ${d.status}`);
      }
      const running = await store.getCanary(d.service);
      if (running) {
        throw new HttpError(409, `deployment ${running.id} is already running as a canary for this service`);
      }
      const t = now();
      const updated = await store.transition(id, ["pending_approval"], {
        status: "canary",
        canary_weight: steps[0],
        approved_by: approver,
        approved_at: t,
        canary_started_at: t,
      });
      if (!updated) throw new HttpError(409, "deployment changed state, refresh and try again");
      await audit(approver, "deployment.approved", updated, comment || "");
      notifier.notify("deployment.canary_started", summary(updated));
      return updated;
    },

    async reject(id, actor, reason) {
      const d = await mustGet(id);
      if (d.status !== "pending_approval") {
        throw new HttpError(409, `cannot reject a deployment in status ${d.status}`);
      }
      const updated = await store.transition(id, ["pending_approval"], {
        status: "rejected",
        rollback_reason: reason || "rejected",
      });
      if (!updated) throw new HttpError(409, "deployment changed state, refresh and try again");
      await audit(actor, "deployment.rejected", updated, reason || "");
      notifier.notify("deployment.rejected", summary(updated));
      return updated;
    },

    // Move the canary to the next traffic step. The last step makes the release live.
    async advance(id, actor) {
      const d = await mustGet(id);
      if (d.status !== "canary") {
        throw new HttpError(409, `only a canary can be advanced (status is ${d.status})`);
      }
      const next = steps.find((s) => s > d.canary_weight);
      if (next === undefined) throw new HttpError(409, "already at the final step");

      let updated;
      if (next === steps[steps.length - 1]) {
        updated = await store.transition(id, ["canary"], { status: "live", canary_weight: next, live_at: now() });
        if (updated) await store.swapUrls(d.service); // new version becomes the stable one
      } else {
        updated = await store.transition(id, ["canary"], { canary_weight: next });
      }
      if (!updated) throw new HttpError(409, "deployment changed state, refresh and try again");

      const live = updated.status === "live";
      await audit(actor, live ? "deployment.live" : "deployment.advanced", updated, `${next}%`);
      notifier.notify(live ? "deployment.live" : "deployment.advanced", summary(updated));
      return updated;
    },

    rollback,

    // Called by the Cloudflare Worker with request/error counts since its last report
    async reportMetrics(id, requests, errors) {
      const d = await mustGet(id);
      if (d.status !== "canary") {
        throw new HttpError(409, `metrics are only accepted for a running canary (status is ${d.status})`);
      }
      if (errors > requests) throw new HttpError(400, "errors cannot be more than requests");
      const updated = await store.addMetrics(id, requests, errors);
      if (!updated) throw new HttpError(409, "deployment is no longer a canary");

      const errorRate = updated.requests ? updated.errors / updated.requests : 0;
      if (updated.requests >= config.minRequests && errorRate > config.errorRateThreshold) {
        const pct = Math.round(errorRate * 1000) / 10;
        const rolled = await rollback(id, "shipguard-auto", `auto-rollback: error rate ${pct}% over ${updated.requests} requests`);
        return { decision: "rolled_back", error_rate: errorRate, deployment: rolled };
      }
      return { decision: "ok", error_rate: errorRate, deployment: updated };
    },

    async dora(service, days) {
      const since = new Date(now().getTime() - days * 24 * 60 * 60 * 1000);
      return computeDora(await store.deploymentsSince(service, since), days);
    },
  };
}

module.exports = { createDeployService };
