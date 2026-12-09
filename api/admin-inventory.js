const {
  supabaseRequest,
  isSameOrigin,
  requireMethod,
  sendApiError
} = require("./_lib/supabase");
const { isAdminRequest } = require("./_lib/admin-auth");

const categories = new Set([
  "colares", "maxi-colares", "pulseiras", "phone-straps",
  "chaveiros", "cintos", "brincos", "outros"
]);
const adminColumns = "id,name,photo,description,category,price,cost,stock,badge";

function isValidProduct(item) {
  return item &&
    typeof item.id === "string" && item.id.length > 0 && item.id.length <= 100 &&
    typeof item.name === "string" && item.name.trim().length > 0 && item.name.trim().length <= 80 &&
    typeof item.photo === "string" && item.photo.length <= 2000000 &&
    typeof item.description === "string" && item.description.length <= 120 &&
    categories.has(item.category) &&
    (item.price === null || (Number.isFinite(item.price) && item.price >= 0)) &&
    (item.cost === null || (Number.isFinite(item.cost) && item.cost >= 0)) &&
    Number.isSafeInteger(item.stock) && item.stock >= 0 &&
    (item.badge === undefined || (typeof item.badge === "string" && item.badge.length <= 80));
}

function toProductRow(item) {
  if (!isValidProduct(item)) throw new Error("Os dados do produto são inválidos.");
  return {
    id: item.id,
    name: item.name.trim(),
    photo: item.photo,
    description: item.description,
    category: item.category,
    price: item.price,
    cost: item.cost,
    stock: item.stock,
    badge: item.badge || ""
  };
}

async function loadInventory() {
  return supabaseRequest(`products?select=${adminColumns}&order=name.asc`, { method: "GET" });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["GET", "POST", "PATCH", "DELETE"])) return;
  if (req.method !== "GET" && !isSameOrigin(req)) {
    return res.status(403).json({ error: "Origem da solicitação não permitida." });
  }

  try {
    if (!isAdminRequest(req)) return res.status(401).json({ error: "Entre na área administrativa novamente." });

    if (req.method === "GET") {
      return res.status(200).json({ products: await loadInventory() });
    }

    if (req.method === "POST") {
      const body = req.body;
      if (req.query.action === "import") {
        if (!body || !Array.isArray(body.products) || body.products.length < 1 || body.products.length > 500 ||
            body.products.some((item) => !isValidProduct(item))) {
          return res.status(400).json({ error: "O arquivo de migração do inventário é inválido." });
        }
        await supabaseRequest("rpc/initialize_inventory", {
          method: "POST",
          body: JSON.stringify({ p_items: body.products.map(toProductRow) })
        });
        return res.status(201).json({ products: await loadInventory() });
      }

      const product = toProductRow(body);
      const created = await supabaseRequest("products", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(product)
      });
      return res.status(201).json({ product: created[0] });
    }

    const body = req.body;
    const id = typeof body?.id === "string" ? body.id : "";
    if (!id || id.length > 100) return res.status(400).json({ error: "Identificador do produto inválido." });

    if (req.method === "PATCH") {
      const product = toProductRow({ ...body, id });
      const updated = await supabaseRequest(`products?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(product)
      });
      if (!updated.length) return res.status(404).json({ error: "Produto não encontrado." });
      return res.status(200).json({ product: updated[0] });
    }

    const removed = await supabaseRequest(`products?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=representation" }
    });
    if (!removed.length) return res.status(404).json({ error: "Produto não encontrado." });
    return res.status(200).json({ removed: true });
  } catch (error) {
    if (error.message === "Os dados do produto são inválidos.") {
      return res.status(400).json({ error: error.message });
    }
    return sendApiError(res, error);
  }
};
