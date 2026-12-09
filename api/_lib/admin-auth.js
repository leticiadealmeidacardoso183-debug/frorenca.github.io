const crypto = require("node:crypto");

const cookieName = "florenca_admin_session";
const sessionDurationSeconds = 8 * 60 * 60;

function getSecret() {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("ADMIN_SESSION_SECRET deve ter pelo menos 32 caracteres.");
  }
  return secret;
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function sign(payload) {
  return crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
}

function createSession(username) {
  const payload = Buffer.from(JSON.stringify({
    username,
    expiresAt: Date.now() + sessionDurationSeconds * 1000
  })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function parseCookies(header) {
  return Object.fromEntries(String(header || "").split(";").map((part) => {
    const separator = part.indexOf("=");
    if (separator < 0) return ["", ""];
    return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
  }).filter(([name]) => name));
}

function isAdminRequest(req) {
  const token = parseCookies(req.headers.cookie)[cookieName];
  if (!token) return false;
  const separator = token.lastIndexOf(".");
  if (separator < 1) return false;

  const payload = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (!safeEqual(signature, sign(payload))) return false;

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return session.username === process.env.ADMIN_USERNAME &&
      Number.isFinite(session.expiresAt) &&
      session.expiresAt > Date.now();
  } catch {
    return false;
  }
}

function setSessionCookie(req, res, token) {
  const secure = req.headers["x-forwarded-proto"] === "https" || Boolean(req.socket && req.socket.encrypted);
  res.setHeader("Set-Cookie", `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionDurationSeconds}${secure ? "; Secure" : ""}`);
}

function clearSessionCookie(req, res) {
  const secure = req.headers["x-forwarded-proto"] === "https" || Boolean(req.socket && req.socket.encrypted);
  res.setHeader("Set-Cookie", `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`);
}

function verifyCredentials(username, password) {
  const expectedUsername = process.env.ADMIN_USERNAME;
  const expectedPassword = process.env.ADMIN_PASSWORD;
  if (!expectedUsername || !expectedPassword) {
    throw new Error("Configure ADMIN_USERNAME e ADMIN_PASSWORD no ambiente do servidor.");
  }
  return safeEqual(username, expectedUsername) && safeEqual(password, expectedPassword);
}

module.exports = {
  createSession,
  isAdminRequest,
  setSessionCookie,
  clearSessionCookie,
  verifyCredentials
};
