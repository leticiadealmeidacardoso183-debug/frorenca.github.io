const { requireMethod } = require("./_lib/supabase");
const { isAdminRequest } = require("./_lib/admin-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["GET"])) return;
  try {
    return res.status(200).json({ authenticated: isAdminRequest(req) });
  } catch (error) {
    console.error("Não foi possível validar a sessão administrativa.", error.message);
    return res.status(503).json({ error: "A autenticação administrativa ainda não está configurada no servidor." });
  }
};
