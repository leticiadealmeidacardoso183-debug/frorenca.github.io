const { get: getCoupon, discountInCents } = require("../coupons");
const { estimate: estimateShipping, normalizeCep } = require("../shipping");
const {
  supabaseRequest,
  isSameOrigin,
  requireMethod,
  sendApiError
} = require("./_lib/supabase");

function isUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["POST"])) return;
  if (!isSameOrigin(req)) return res.status(403).json({ error: "Origem da solicitação não permitida." });

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ error: "Os dados do pedido são inválidos." });
  }
  if (!process.env.DEMO_CHECKOUT_ENABLED || process.env.DEMO_CHECKOUT_ENABLED !== "true") {
    return res.status(503).json({ error: "A finalização demonstrativa está desativada neste servidor." });
  }
  if (!isUuid(body.id) || !["card-demo-simulated", "pix-demo-pending"].includes(body.status)) {
    return res.status(400).json({ error: "Identificador ou situação do pedido inválidos." });
  }
  if (
    (body.status === "card-demo-simulated" && !["credit", "debit"].includes(body.paymentMethod)) ||
    (body.status === "pix-demo-pending" && body.paymentMethod !== "pix") ||
    !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100
  ) {
    return res.status(400).json({ error: "Forma de pagamento ou itens inválidos." });
  }

  const items = [];
  const seen = new Set();
  for (const item of body.items) {
    if (
      !item || typeof item.name !== "string" || item.name.trim().length < 1 ||
      item.name.length > 80 || !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 || item.quantity > 100
    ) {
      return res.status(400).json({ error: "Um ou mais produtos ou quantidades são inválidos." });
    }
    const key = item.name.toLocaleLowerCase("pt-BR");
    if (seen.has(key)) return res.status(400).json({ error: "O pedido contém produtos repetidos." });
    seen.add(key);
    items.push({ name: item.name.trim(), quantity: item.quantity });
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const deliveryAddress = typeof body.deliveryAddress === "string" ? body.deliveryAddress.trim() : "";
  const postalCode = normalizeCep(body.postalCode);
  const couponCode = typeof body.couponCode === "string" ? body.couponCode.trim().toUpperCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length > 40 ||
      deliveryAddress.length > 300 || !/^\d{8}$/.test(postalCode)) {
    return res.status(400).json({ error: "Confira o e-mail, o telefone, o endereço e o CEP do pedido." });
  }
  if (couponCode && !getCoupon(couponCode)) {
    return res.status(400).json({ error: "O cupom informado não é válido." });
  }

  try {
    const products = await supabaseRequest(
      "products?select=id,name,price,stock&limit=1000",
      { method: "GET" }
    );
    const productByName = new Map(products.map((product) => [product.name.toLocaleLowerCase("pt-BR"), product]));
    let subtotalCents = 0;
    for (const item of items) {
      const product = productByName.get(item.name.toLocaleLowerCase("pt-BR"));
      if (!product || !Number.isFinite(Number(product.price))) {
        return res.status(409).json({ error: `O produto "${item.name}" não está disponível para venda.` });
      }
      item.name = product.name;
      subtotalCents += Math.round(Number(product.price) * 100) * item.quantity;
    }
    const totalQuantity = items.reduce((total, item) => total + item.quantity, 0);
    const discountCents = discountInCents(couponCode, subtotalCents);
    let shipping;
    try {
      shipping = estimateShipping(postalCode, totalQuantity);
    } catch (error) {
      return res.status(400).json({ error: error.message || "Não foi possível calcular o frete." });
    }
    const order = {
      id: body.id,
      created_at: new Date().toISOString(),
      status: body.status,
      payment_method: body.paymentMethod,
      payment_id: "",
      email,
      phone,
      delivery_address: deliveryAddress,
      postal_code: postalCode,
      shipping_method: "pac",
      shipping_cents: shipping.pacCents,
      merchandise_subtotal_cents: subtotalCents,
      total_cents: subtotalCents - discountCents + shipping.pacCents,
      items
    };
    const result = await supabaseRequest("rpc/record_order", {
      method: "POST",
      body: JSON.stringify({
        p_order: order,
        p_deduct_stock: body.status === "card-demo-simulated"
      })
    });
    return res.status(201).json({ order: { ...order, createdAt: order.created_at }, result });
  } catch (error) {
    return sendApiError(res, error);
  }
};
