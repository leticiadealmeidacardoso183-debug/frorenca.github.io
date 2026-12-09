const { isSameOrigin, requireMethod } = require("./_lib/supabase");
const { clearSessionCookie } = require("./_lib/admin-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["POST"])) return;
  if (!isSameOrigin(req)) return res.status(403).json({ error: "Origem da solicitação não permitida." });
  clearSessionCookie(req, res);
  return res.status(200).json({ authenticated: false });
};
