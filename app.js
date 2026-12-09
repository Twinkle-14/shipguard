const express = require("express");
const app = express();
const VERSION = process.env.APP_VERSION || "1.0.0";

app.get("/", (req, res) => {
  res.json({ app: "ShipGuard demo", version: VERSION });
});

app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

module.exports = app;