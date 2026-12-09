const { isSameOrigin, requireMethod } = require("./_lib/supabase");
const { createSession, setSessionCookie, verifyCredentials } = require("./_lib/admin-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["POST"])) return;
  if (!isSameOrigin(req)) return res.status(403).json({ error: "Origem da solicitação não permitida." });

  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string" ||
      username.length > 120 || password.length > 256) {
    return res.status(400).json({ error: "Informe o login e a senha." });
  }

  try {
    if (!verifyCredentials(username, password)) {
      return res.status(401).json({ error: "Login ou senha inválidos." });
    }
    setSessionCookie(req, res, createSession(username));
    return res.status(200).json({ authenticated: true });
  } catch (error) {
    console.error("Configuração da autenticação administrativa inválida.", error.message);
    return res.status(503).json({ error: "A autenticação administrativa ainda não está configurada no servidor." });
  }
};
