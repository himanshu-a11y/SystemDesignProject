const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const SESSION_COOKIE_NAME = "expense_admin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const BCRYPT_ROUNDS = 10;

function isProduction() {
  return process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
}

function getSessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (isProduction()) {
    throw new Error("SESSION_SECRET environment variable must be set in production (at least 16 characters)");
  }
  return secret || "dev-only-session-secret-change-in-prod";
}

async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

async function verifyPassword(password, passwordHash) {
  if (!password || !passwordHash) return false;
  return bcrypt.compare(password, passwordHash);
}

function signPayload(encodedPayload) {
  return crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
}

function createSessionToken(user) {
  const userId = typeof user === "object" && user !== null ? Number(user.id) : null;
  const email = typeof user === "object" && user !== null ? user.email : user;
  if (!Number.isInteger(userId) || userId <= 0 || !email) {
    throw new Error("Valid user id and email are required for session token");
  }
  const payload = {
    userId,
    email: String(email).toLowerCase(),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = signPayload(encoded);
  return `${encoded}.${signature}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encoded, signature] = parts;
  if (!encoded || !signature) return null;

  const expected = signPayload(encoded);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (
      !payload ||
      !Number.isInteger(payload.userId) ||
      payload.userId <= 0 ||
      !payload.email ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { id: payload.userId, email: payload.email };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") {
    return cookies;
  }
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function getAuthenticatedAdmin(req) {
  const cookies = parseCookies(req.headers && req.headers.cookie);
  return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
}

function isHttpsRequest(req) {
  if (!req) return false;
  if (req.secure) return true;
  const proto = req.headers && req.headers["x-forwarded-proto"];
  return typeof proto === "string" && proto.split(",")[0].trim() === "https";
}

function serializeSessionCookie(token, { maxAgeSeconds = SESSION_TTL_SECONDS, secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

function serializeClearSessionCookie(secure = false) {
  return serializeSessionCookie("", { maxAgeSeconds: 0, secure });
}

async function ensureInitialAdmin(repo) {
  if (typeof repo.initSchema === "function") {
    await repo.initSchema();
  }
  const email = process.env.ADMIN_EMAIL ? process.env.ADMIN_EMAIL.trim().toLowerCase() : "";
  const password = process.env.ADMIN_PASSWORD || "";
  if (!email || !password) {
    return null;
  }
  const existing = await repo.findAdminByEmail(email);
  if (existing) {
    return existing;
  }
  const passwordHash = await hashPassword(password);
  return repo.createAdminIfMissing(email, passwordHash);
}

module.exports = {
  SESSION_COOKIE_NAME,
  isProduction,
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  getAuthenticatedAdmin,
  isHttpsRequest,
  serializeSessionCookie,
  serializeClearSessionCookie,
  ensureInitialAdmin,
};
