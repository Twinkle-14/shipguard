const { loadConfig } = require("./src/config");
const { createPool, migrate } = require("./src/db");
const { createStore } = require("./src/store");
const { createNotifier } = require("./src/notifier");
const { createApp } = require("./app");

async function main() {
  const config = loadConfig();
  if (!config.apiKey) console.warn("SHIPGUARD_API_KEY is not set: CI/worker endpoints will refuse requests");
  if (!config.adminToken) console.warn("ADMIN_TOKEN is not set: dashboard endpoints will refuse requests");

  const pool = await createPool(config);
  await migrate(pool);

  const app = createApp({
    store: createStore(pool),
    config,
    notifier: createNotifier({ url: config.n8nWebhookUrl }),
  });

  const server = app.listen(config.port, () => {
    console.log(`ShipGuard running on port ${config.port}`);
  });

  const shutdown = () => {
    server.close(() => pool.end().finally(() => process.exit(0)));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
