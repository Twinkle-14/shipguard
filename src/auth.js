const crypto = require("node:crypto");

// Compare secrets in constant time (hashing first makes lengths equal)
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Fails closed: if the secret is not configured, the route is NOT open.
function requireApiKey(config) {
  return (req, res, next) => {
    if (!config.apiKey) {
      return res.status(503).json({ error: "SHIPGUARD_API_KEY is not configured" });
    }
    if (!safeEqual(req.get("x-api-key") || "", config.apiKey)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    req.actor = "ci";
    next();
  };
}

function requireAdmin(config) {
  return (req, res, next) => {
    if (!config.adminToken) {
      return res.status(503).json({ error: "ADMIN_TOKEN is not configured" });
    }
    const header = req.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!safeEqual(token, config.adminToken)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    req.actor = "admin";
    next();
  };
}

module.exports = { requireApiKey, requireAdmin };
