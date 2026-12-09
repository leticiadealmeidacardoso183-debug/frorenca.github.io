const { requireMethod } = require("./_lib/supabase");
const { getPayment, syncPayment } = require("./_lib/payments");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["GET"])) return;
  const paymentId = typeof req.query.id === "string" ? req.query.id : "";
  if (!/^\d{1,24}$/.test(paymentId)) {
    return res.status(400).json({ error: "Identificador de pagamento inválido." });
  }

  try {
    const payment = await getPayment(paymentId);
    await syncPayment(payment);
    return res.status(200).json({ status: payment.status });
  } catch (error) {
    console.error("Falha ao consultar o status do pagamento.", error.message);
    return res.status(503).json({ error: "Não foi possível consultar o pagamento agora." });
  }
};
