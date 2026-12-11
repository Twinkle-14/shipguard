// Sends events to an n8n webhook. Never blocks or breaks a deployment if n8n is down.
function createNotifier({ url, fetchImpl = fetch, timeoutMs = 3000, logger = console } = {}) {
  return {
    notify(event, payload = {}) {
      if (!url) return;
      fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event, at: new Date().toISOString(), ...payload }),
        signal: AbortSignal.timeout(timeoutMs),
      }).catch((err) => logger.warn(`notification failed (${event}): ${err.message}`));
    },
  };
}

module.exports = { createNotifier };
