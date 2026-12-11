const { HttpError } = require("./errors");

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function str(value, name, { required = true, max = 200 } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new HttpError(400, `${name} is required`);
    return null;
  }
  if (typeof value !== "string") throw new HttpError(400, `${name} must be text`);
  const trimmed = value.trim();
  if (!trimmed && required) throw new HttpError(400, `${name} is required`);
  if (trimmed.length > max) throw new HttpError(400, `${name} is too long (max ${max})`);
  return trimmed || null;
}

function serviceName(value, name = "service") {
  const v = str(value, name, { max: 63 });
  if (!NAME_RE.test(v)) {
    throw new HttpError(400, `${name} must be lowercase letters, numbers and dashes`);
  }
  return v;
}

function httpUrl(value, name) {
  const v = str(value, name, { max: 500 });
  let u;
  try {
    u = new URL(v);
  } catch {
    throw new HttpError(400, `${name} must be a valid URL`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new HttpError(400, `${name} must start with http:// or https://`);
  }
  return v.replace(/\/+$/, "");
}

function optionalDate(value, name) {
  if (value === undefined || value === null || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${name} must be a valid date`);
  return d;
}

function nonNegInt(value, name, max = 1e9) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new HttpError(400, `${name} must be a whole number from 0 to ${max}`);
  }
  return value;
}

function idParam(value) {
  if (!/^\d{1,9}$/.test(String(value))) throw new HttpError(400, "invalid id");
  return Number(value);
}

module.exports = { str, serviceName, httpUrl, optionalDate, nonNegInt, idParam };
