function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error("Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no ambiente do servidor.");
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("SUPABASE_URL não é uma URL válida.");
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.hostname !== "localhost") {
    throw new Error("SUPABASE_URL deve usar HTTPS.");
  }

  return { url: parsedUrl.origin, serviceRoleKey };
}

async function supabaseRequest(path, options) {
  const { url, serviceRoleKey } = getSupabaseConfig();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      ...(options && options.headers)
    }
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("O banco retornou uma resposta inválida.");
    }
  }
  if (!response.ok) {
    const error = new Error(data && data.message ? data.message : "A operação no banco de dados falhou.");
    error.status = response.status;
    error.code = data && data.code;
    throw error;
  }
  return data;
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function requireMethod(req, res, methods) {
  if (methods.includes(req.method)) return true;
  res.setHeader("Allow", methods.join(", "));
  res.status(405).json({ error: "Método não permitido." });
  return false;
}

function sendApiError(res, error) {
  console.error("Falha na API do banco de dados.", error.message);
  if (error.status === 409 || error.code === "P0001") {
    return res.status(409).json({ error: error.message || "O estoque mudou. Atualize o catálogo e tente novamente." });
  }
  if (error.status === 401 || error.status === 403) {
    return res.status(503).json({ error: "A conexão com o banco não está configurada corretamente." });
  }
  return res.status(503).json({
    error: "Não foi possível acessar o banco de dados. Confira a configuração e tente novamente."
  });
}

module.exports = { supabaseRequest, isSameOrigin, requireMethod, sendApiError };
