const { supabaseRequest, requireMethod } = require("./_lib/supabase");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["GET"])) return;
  try {
    await supabaseRequest("products?select=id&limit=1", { method: "GET" });
    return res.status(200).json({ database: "connected" });
  } catch (error) {
    console.error("Verificação de conexão ao banco falhou.", error.message);
    return res.status(503).json({ database: "unavailable", error: "Banco indisponível ou não configurado." });
  }
};
