const { supabaseRequest } = require("./supabase");

const paymentStatuses = new Set([
  "approved", "pending", "in_process", "authorized", "in_mediation", "rejected", "cancelled"
]);

async function getPayment(paymentId) {
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) throw new Error("O token privado do Mercado Pago não está configurado.");

  const response = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!response.ok) throw new Error(`Consulta de pagamento falhou (${response.status}).`);
  const payment = await response.json();
  if (!payment || typeof payment.status !== "string" || payment.id === undefined) {
    throw new Error("O Mercado Pago retornou uma resposta de pagamento inválida.");
  }
  return payment;
}

async function syncPayment(payment) {
  const orderId = typeof payment.external_reference === "string" ? payment.external_reference : "";
  if (!orderId) return false;
  const order = await supabaseRequest(
    `orders?select=id&id=eq.${encodeURIComponent(orderId)}&limit=1`,
    { method: "GET" }
  );
  if (!order.length) return false;

  let status = payment.status;
  if (["refunded", "charged_back"].includes(status)) status = "cancelled";
  if (!paymentStatuses.has(status)) {
    throw new Error(`Status de pagamento não suportado: ${status}`);
  }
  await supabaseRequest("rpc/update_payment_order", {
    method: "POST",
    body: JSON.stringify({
      p_id: orderId,
      p_status: status,
      p_payment_id: String(payment.id)
    })
  });
  return true;
}

module.exports = { getPayment, syncPayment };
