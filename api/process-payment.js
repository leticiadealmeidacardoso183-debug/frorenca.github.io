const { get, discountInCents } = require("../coupons");
const { estimate: estimateShipping, defaultMethod: shippingMethod } = require("../shipping");
const { supabaseRequest, sendApiError } = require("./_lib/supabase");

let paymentMethodsCache;
let paymentMethodsCacheExpiresAt = 0;

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;

  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function createDiscountedItems(lines, totalDiscountCents, subtotalCents) {
  const allocations = lines.map((line, index) => {
    const proportionalShare = totalDiscountCents * line.unitPriceCents * line.quantity / subtotalCents;
    const allocatedCents = Math.floor(proportionalShare);
    return {
      line,
      index,
      discountCents: allocatedCents,
      remainder: proportionalShare - allocatedCents
    };
  });
  let remainingCents = totalDiscountCents - allocations.reduce((sum, item) => sum + item.discountCents, 0);

  allocations
    .slice()
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index)
    .slice(0, remainingCents)
    .forEach((item) => {
      item.discountCents += 1;
    });

  return allocations.flatMap(({ line, discountCents }) => {
    const discountPerUnit = Math.floor(discountCents / line.quantity);
    const extraDiscountUnits = discountCents % line.quantity;
    const regularUnits = line.quantity - extraDiscountUnits;
    const regularUnitPrice = line.unitPriceCents - discountPerUnit;
    const discountedUnitPrice = regularUnitPrice - 1;
    const items = [];

    if (regularUnits > 0) {
      items.push({
        title: line.name,
        quantity: regularUnits,
        unit_price: regularUnitPrice / 100,
        currency_id: "BRL"
      });
    }

    if (extraDiscountUnits > 0) {
      items.push({
        title: line.name,
        quantity: extraDiscountUnits,
        unit_price: discountedUnitPrice / 100,
        currency_id: "BRL"
      });
    }

    return items;
  });
}

async function getPaymentMethods(accessToken) {
  if (paymentMethodsCache && Date.now() < paymentMethodsCacheExpiresAt) return paymentMethodsCache;

  const response = await fetch("https://api.mercadopago.com/v1/payment_methods", {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!response.ok) throw new Error(`Consulta de meios de pagamento falhou (${response.status}).`);

  const methods = await response.json();
  if (!Array.isArray(methods)) throw new Error("Resposta inválida ao consultar meios de pagamento.");
  paymentMethodsCache = methods;
  paymentMethodsCacheExpiresAt = Date.now() + 5 * 60 * 1000;
  return methods;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: "Origem da solicitação não permitida." });
  }

  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) {
    return res.status(503).json({ error: "O token privado do Mercado Pago não está configurado na Vercel." });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ error: "Dados de pagamento inválidos." });
  }

  const destinationCep = typeof body.postalCode === "string" ? body.postalCode : "";
  if (!/^\d{8}$/.test(destinationCep)) {
    return res.status(400).json({ error: "Informe um CEP válido para calcular o frete PAC automaticamente." });
  }

  const expectedPaymentType = body.paymentMethod === "credit"
    ? "credit_card"
    : body.paymentMethod === "debit"
      ? "debit_card"
      : "";
  const cardData = body.cardData;
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const deliveryAddress = typeof body.deliveryAddress === "string" ? body.deliveryAddress.trim() : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  if (!expectedPaymentType || !cardData || typeof cardData !== "object") {
    return res.status(400).json({ error: "Escolha crédito ou débito e preencha os campos seguros do Mercado Pago." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Informe um e-mail válido." });
  }
  if (phone.length > 40 || deliveryAddress.length > 300) {
    return res.status(400).json({ error: "O telefone ou endereço informado é inválido." });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return res.status(400).json({ error: "Não foi possível identificar esta tentativa de pagamento." });
  }
  if (
    typeof cardData.token !== "string" ||
    cardData.token.length < 8 ||
    cardData.token.length > 2048 ||
    typeof cardData.paymentMethodId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,60}$/.test(cardData.paymentMethodId) ||
    cardData.paymentTypeId !== expectedPaymentType ||
    !Number.isInteger(cardData.installments) ||
    cardData.installments < 1 ||
    cardData.installments > 24
  ) {
    return res.status(400).json({ error: "Os dados do cartão não passaram na validação do Mercado Pago." });
  }

  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 4) {
    return res.status(400).json({ error: "O pedido não contém produtos válidos." });
  }

  const seenProducts = new Set();
  const lines = [];
  let inventory;
  try {
    inventory = await supabaseRequest("products?select=id,name,price,stock&limit=1000", { method: "GET" });
  } catch (error) {
    return sendApiError(res, error);
  }

  for (const item of body.items) {
    if (
      !item ||
      typeof item.name !== "string" ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 100 ||
      seenProducts.has(item.name)
    ) {
      return res.status(400).json({ error: "Um ou mais produtos ou quantidades do pedido são inválidos." });
    }

    seenProducts.add(item.name);
    const matches = inventory.filter((product) => product.name === item.name);
    if (matches.length !== 1 || !Number.isFinite(Number(matches[0].price))) {
      return res.status(409).json({ error: `O produto "${item.name}" não está disponível para venda.` });
    }
    if (matches[0].stock < item.quantity) {
      return res.status(409).json({ error: `Estoque insuficiente de "${item.name}". Atualize a sacola e tente novamente.` });
    }
    lines.push({
      name: matches[0].name,
      quantity: item.quantity,
      unitPriceCents: Math.round(Number(matches[0].price) * 100)
    });
  }

  const subtotalCents = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 50) {
    return res.status(400).json({ error: "O total do pedido não é válido para pagamento." });
  }

  const couponCode = typeof body.couponCode === "string" ? body.couponCode.trim().toUpperCase() : "";
  if (couponCode && !get(couponCode)) {
    return res.status(400).json({ error: "O cupom informado não é válido. Volte ao carrinho e confira o desconto." });
  }
  const totalDiscountCents = discountInCents(couponCode, subtotalCents);
  let shippingEstimate;
  try {
    const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0);
    shippingEstimate = estimateShipping(destinationCep, totalQuantity, subtotalCents);
  } catch (error) {
    return res.status(400).json({ error: error.message || "Não foi possível calcular o frete deste pedido." });
  }
  const shippingCents = shippingEstimate.pacCents;
  const totalCents = subtotalCents - totalDiscountCents + shippingCents;
  if (!Number.isSafeInteger(totalCents) || totalCents < 50) {
    return res.status(400).json({ error: "O total do pedido com frete não é válido para pagamento." });
  }

  const payerIdentification = cardData.payerIdentification;
  const payer = { email };
  if (payerIdentification) {
    const identificationType = payerIdentification.type;
    const identificationNumber = typeof payerIdentification.number === "string"
      ? payerIdentification.number.replace(/\D/g, "")
      : "";
    if (
      !["CPF", "CNPJ"].includes(identificationType) ||
      !/^(?:\d{11}|\d{14})$/.test(identificationNumber)
    ) {
      return res.status(400).json({ error: "Confira o documento informado no formulário do Mercado Pago." });
    }
    payer.identification = { type: identificationType, number: identificationNumber };
  }

  try {
    const methods = await getPaymentMethods(accessToken);
    const selectedMethodIsActive = methods.some((method) =>
      method.id === cardData.paymentMethodId &&
      method.payment_type_id === expectedPaymentType &&
      method.status === "active"
    );
    if (!selectedMethodIsActive) {
      return res.status(400).json({ error: "A bandeira selecionada não está disponível para essa forma de pagamento." });
    }

    const orderId = idempotencyKey;
    const order = {
      id: orderId,
      created_at: new Date().toISOString(),
      status: "in_process",
      payment_method: body.paymentMethod,
      payment_id: "",
      email,
      phone,
      delivery_address: deliveryAddress,
      postal_code: destinationCep,
      shipping_method: shippingMethod,
      shipping_cents: shippingCents,
      merchandise_subtotal_cents: subtotalCents,
      total_cents: totalCents,
      items: lines.map((line) => ({ name: line.name, quantity: line.quantity }))
    };
    try {
      await supabaseRequest("rpc/record_order", {
        method: "POST",
        body: JSON.stringify({ p_order: order, p_deduct_stock: true })
      });
    } catch (error) {
      return sendApiError(res, error);
    }

    const paymentResponse = await fetch("https://api.mercadopago.com/v1/payments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": idempotencyKey
      },
      body: JSON.stringify({
        token: cardData.token,
        transaction_amount: Number((totalCents / 100).toFixed(2)),
        installments: cardData.installments,
        payment_method_id: cardData.paymentMethodId,
        ...(cardData.issuerId ? { issuer_id: String(cardData.issuerId) } : {}),
        payer,
        description: `Pedido Florença: ${lines.map((line) => `${line.name} x${line.quantity}`).join(", ")} · Frete ${shippingMethod.toUpperCase()}`,
        external_reference: orderId
      })
    });

    if (!paymentResponse.ok) {
      console.error("Mercado Pago rejeitou a solicitação de pagamento.", paymentResponse.status);
      await supabaseRequest("rpc/update_payment_order", {
        method: "POST",
        body: JSON.stringify({ p_id: orderId, p_status: "rejected" })
      });
      return res.status(502).json({ error: "O Mercado Pago não conseguiu processar a solicitação. Confira os dados ou tente novamente." });
    }

    const payment = await paymentResponse.json();
    if (!payment || typeof payment.status !== "string" || payment.id === undefined) {
      console.error("Mercado Pago retornou uma resposta de pagamento inválida.");
      return res.status(502).json({ error: "Não foi possível confirmar a resposta do Mercado Pago." });
    }

    await supabaseRequest("rpc/update_payment_order", {
      method: "POST",
      body: JSON.stringify({
        p_id: orderId,
        p_status: payment.status,
        p_payment_id: String(payment.id)
      })
    });

    return res.status(200).json({
      paymentId: String(payment.id),
      orderId,
      status: payment.status
    });
  } catch (error) {
    console.error("Falha ao comunicar com o Mercado Pago.", error.message);
    if (error.status || error.code) return sendApiError(res, error);
    return res.status(502).json({ error: "Não foi possível concluir a tentativa. O pedido foi preservado para uma nova verificação; tente novamente sem iniciar outro checkout." });
  }
};
