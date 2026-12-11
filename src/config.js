function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT) || 3000,
    isProduction: env.NODE_ENV === "production",
    databaseUrl: env.DATABASE_URL || "",
    // Used by CI and the Cloudflare Worker (machine-to-machine)
    apiKey: env.SHIPGUARD_API_KEY || "",
    // Used by humans for approve / reject / rollback / dashboards
    adminToken: env.ADMIN_TOKEN || "",
    // n8n webhook that receives notifications (optional)
    n8nWebhookUrl: env.N8N_WEBHOOK_URL || "",
    // Auto-rollback rules for a canary
    errorRateThreshold: Number(env.ERROR_RATE_THRESHOLD) || 0.05,
    minRequests: Number(env.MIN_REQUESTS) || 20,
    // Traffic steps. Reaching the last step means the release is live.
    canarySteps: [10, 50, 100],
  };
}

module.exports = { loadConfig };
