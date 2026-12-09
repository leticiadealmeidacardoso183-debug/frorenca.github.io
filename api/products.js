const { supabaseRequest, requireMethod, sendApiError } = require("./_lib/supabase");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!requireMethod(req, res, ["GET"])) return;

  try {
    const products = await supabaseRequest(
      "products?select=id,name,photo,description,category,price,stock,badge&order=name.asc",
      { method: "GET" }
    );
    return res.status(200).json({ products });
  } catch (error) {
    return sendApiError(res, error);
  }
};
