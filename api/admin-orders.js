const { supabaseRequest, requireMethod, sendApiError } = require("./_lib/supabase");
const { isAdminRequest } = require("./_lib/admin-auth");

function fromOrderRow(order) {
  return {
    id: order.id,
    createdAt: order.created_at,
    status: order.status,
    paymentMethod: order.payment_method,
    paymentId: order.payment_id,
    email: order.email,
    phone: order.phone,
    deliveryAddress: order.delivery_address,
    postalCode: order.postal_code,
    shippingMethod: order.shipping_method,
    shippingCents: order.shipping_cents,
    merchandiseSubtotalCents: order.merchandise_subtotal_cents,
    totalCents: order.total_cents,
    items: order.items
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["GET"])) return;

  try {
    if (!isAdminRequest(req)) return res.status(401).json({ error: "Entre na área administrativa novamente." });
    const orders = await supabaseRequest(
      "orders?select=id,created_at,status,payment_method,payment_id,email,phone,delivery_address,postal_code,shipping_method,shipping_cents,merchandise_subtotal_cents,total_cents,items&order=created_at.desc&limit=500",
      { method: "GET" }
    );
    return res.status(200).json({ orders: orders.map(fromOrderRow) });
  } catch (error) {
    return sendApiError(res, error);
  }
};
