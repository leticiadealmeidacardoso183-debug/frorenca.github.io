const crypto = require("node:crypto");
const { getPayment, syncPayment } = require("./_lib/payments");
const { requireMethod } = require("./_lib/supabase");

function isValidSignature(req, paymentId) {
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  const signatureHeader = req.headers["x-signature"];
  const requestId = req.headers["x-request-id"];
  if (!secret || typeof signatureHeader !== "string" || typeof requestId !== "string") return false;

  const fields = Object.fromEntries(signatureHeader.split(",").map((part) => {
    const separator = part.indexOf("=");
    return separator < 0
      ? ["", ""]
      : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
  }).filter(([name]) => name));
  if (!fields.ts || !fields.v1 || !/^[a-f0-9]{64}$/i.test(fields.v1)) return false;

  const manifest = `id:${paymentId};request-id:${requestId};ts:${fields.ts};`;
  const expected = crypto.createHmac("sha256", secret).update(manifest).digest();
  const received = Buffer.from(fields.v1, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["POST"])) return;

  const paymentId = req.body && req.body.data && String(req.body.data.id || "");
  if (!/^\d{1,24}$/.test(paymentId) || !isValidSignature(req, paymentId)) {
    return res.status(401).json({ error: "Notificação não autenticada." });
  }

  try {
    const payment = await getPayment(paymentId);
    await syncPayment(payment);
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Falha ao sincronizar notificação do Mercado Pago.", error.message);
    return res.status(503).json({ error: "A notificação não pôde ser processada." });
  }
};
