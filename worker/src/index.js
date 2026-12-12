// ShipGuard router: splits traffic between the stable and canary versions
// and reports request/error counts back so ShipGuard can auto-rollback.

const CONFIG_TTL_MS = 5000;     // short, so a rollback reaches users within seconds
const FLUSH_EVERY_REQUESTS = 10;
const FLUSH_EVERY_MS = 15000;
const COOKIE = "sg_bucket";

const state = {
  config: null,
  configAt: 0,
  pending: { id: null, requests: 0, errors: 0 },
  lastFlush: 0,
};

export function resetState() {
  state.config = null;
  state.configAt = 0;
  state.pending = { id: null, requests: 0, errors: 0 };
  state.lastFlush = 0;
}

function authHeaders(env) {
  return { "x-api-key": env.SHIPGUARD_API_KEY, "content-type": "application/json" };
}

// Gets routing config. If ShipGuard is unreachable, keep using the last known config.
export async function getConfig(env, fetchImpl, now) {
  if (state.config && now - state.configAt < CONFIG_TTL_MS) return state.config;
  try {
    const url = `${env.SHIPGUARD_URL}/api/config/${encodeURIComponent(env.SERVICE_NAME)}`;
    const res = await fetchImpl(url, { headers: authHeaders(env) });
    if (!res.ok) throw new Error(`config status ${res.status}`);
    state.config = await res.json();
    state.configAt = now;
  } catch (err) {
    if (!state.config) throw err;
    state.configAt = now - CONFIG_TTL_MS + 1000; // retry again in about a second
  }
  return state.config;
}

// Stable per-visitor number 0-99. Visitors with a number below the canary
// percentage get the new version, and stay on it as the percentage grows.
export function bucketFor(request) {
  const cookie = request.headers.get("cookie") || "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{1,2})(?:;|$)`));
  if (m) return { bucket: Number(m[1]), isNew: false };
  return { bucket: Math.floor(Math.random() * 100), isNew: true };
}

export function pickTarget(config, bucket) {
  const useCanary = config.canary_deployment_id !== null && bucket < config.canary_weight;
  return {
    useCanary,
    base: useCanary ? config.canary_url : config.stable_url,
  };
}

function targetUrl(base, requestUrl) {
  const u = new URL(requestUrl);
  return base.replace(/\/+$/, "") + u.pathname + u.search;
}

async function flush(env, fetchImpl, now, force = false) {
  const p = state.pending;
  if (!p.id || p.requests === 0) return;
  if (!force && p.requests < FLUSH_EVERY_REQUESTS && now - state.lastFlush < FLUSH_EVERY_MS) return;
  const batch = { ...p };
  state.pending = { id: null, requests: 0, errors: 0 };
  state.lastFlush = now;
  try {
    const res = await fetchImpl(`${env.SHIPGUARD_URL}/api/deployments/${batch.id}/metrics`, {
      method: "POST",
      headers: authHeaders(env),
      body: JSON.stringify({ requests: batch.requests, errors: batch.errors }),
    });
    if (res.status === 409) { state.configAt = 0; return; } // canary is gone: refetch config next time
    if (!res.ok) throw new Error(`metrics status ${res.status}`);
    const body = await res.json();
    if (body.decision === "rolled_back") state.configAt = 0; // stop sending traffic to it right away
  } catch {
    // put the numbers back so they are not lost
    if (!state.pending.id || state.pending.id === batch.id) {
      state.pending = {
        id: batch.id,
        requests: state.pending.requests + batch.requests,
        errors: state.pending.errors + batch.errors,
      };
    }
  }
}

function record(config, isError) {
  if (state.pending.id !== config.canary_deployment_id) {
    state.pending = { id: config.canary_deployment_id, requests: 0, errors: 0 };
  }
  state.pending.requests += 1;
  if (isError) state.pending.errors += 1;
}

export async function handle(request, env, ctx, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!env.SHIPGUARD_URL || !env.SHIPGUARD_API_KEY || !env.SERVICE_NAME) {
    return new Response("Router is not configured", { status: 503 });
  }

  let config;
  try {
    config = await getConfig(env, fetchImpl, now);
  } catch {
    return new Response("Release service unavailable", { status: 503 });
  }

  const { bucket, isNew } = bucketFor(request);
  const { useCanary, base } = pickTarget(config, bucket);

  const send = (b) =>
    fetchImpl(new Request(targetUrl(b, request.url), request), { redirect: "manual" });

  let response;
  let served = useCanary ? "canary" : "stable";

  if (useCanary) {
    let failed = false;
    try {
      response = await send(base);
      failed = response.status >= 500;
    } catch {
      failed = true;
    }
    record(config, failed);
    if (failed) {
      // GET/HEAD are safe to retry: the visitor gets the stable version instead of an error
      if (request.method === "GET" || request.method === "HEAD") {
        response = await send(config.stable_url);
        served = "stable-fallback";
      } else if (!response) {
        response = new Response("Bad gateway", { status: 502 });
      }
    }
    ctx.waitUntil(flush(env, fetchImpl, now));
  } else {
    response = await send(base);
  }

  const out = new Response(response.body, response);
  out.headers.set("x-shipguard-served", served);
  if (isNew) {
    out.headers.append("set-cookie", `${COOKIE}=${bucket}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`);
  }
  return out;
}

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
};

export { flush };
