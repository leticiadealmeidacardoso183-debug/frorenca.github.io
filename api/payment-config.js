module.exports = function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const publicKey = process.env.MERCADOPAGO_PUBLIC_KEY;
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!publicKey || !accessToken) {
    return res.status(503).json({ error: "As chaves do Mercado Pago não estão configuradas na Vercel." });
  }

  return res.status(200).json({ publicKey });
};
