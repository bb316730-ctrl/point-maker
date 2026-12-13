// Pointr AI proxy (Cloudflare Worker).
// Needs: secret GEMINI_KEY, and a KV namespace bound as LIMITS.
// Fastest first. Each has its own lowest thinking level.
const MODELS = [["gemini-3.5-flash-lite", "minimal"], ["gemini-3.8-flash", "low"]];
const PER_USER = 40;   // AI requests per IP per day
const EVERYONE = 450;  // total per day (KV free plan limits writes)

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization",
};
const reply = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, "content-type": "application/json" },
});
const fail = (status, message, code) => reply(status, { error: { message, code } });

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return fail(405, "POST only");
    if (new URL(req.url).searchParams.get("action"))
      return fail(501, "Registration and sign-in are not set up yet.");
    if (!env.GEMINI_KEY || !env.LIMITS) return fail(500, "Server is not configured.");

    const text = await req.text();
    if (text.length > 15e6) return fail(413, "Images are too large. Send fewer at once.");
    let body;
    try { body = JSON.parse(text); } catch { return fail(400, "Bad request"); }
    if (!Array.isArray(body.contents)) return fail(400, "Bad request");

    const day = new Date().toISOString().slice(0, 10);
    const userKey = `${day}:${req.headers.get("CF-Connecting-IP")}`;
    const allKey = `${day}:all`;
    const used = Number(await env.LIMITS.get(userKey)) || 0;
    const total = Number(await env.LIMITS.get(allKey)) || 0;
    if (used >= PER_USER || total >= EVERYONE)
      return fail(429, "Daily free limit reached.", "pointr_limit");
    const ttl = { expirationTtl: 172800 };
    await env.LIMITS.put(userKey, String(used + 1), ttl);
    await env.LIMITS.put(allKey, String(total + 1), ttl);

    const config = { ...body.generationConfig };
    delete config.temperature; // not supported by these models

    let res;
    for (const [model, thinkingLevel] of MODELS) {
      const payload = JSON.stringify({ contents: body.contents,
        generationConfig: { ...config, thinkingConfig: { thinkingLevel } } });
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        { method: "POST", body: payload,
          headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_KEY } });
      if (![404, 429, 500, 503].includes(res.status)) break;
    }
    // Don't pass key errors to users as if their own key were wrong
    if (res.status === 401 || res.status === 403) return fail(502, "Server AI key problem.");
    return new Response(res.body, {
      status: res.status, headers: { ...CORS, "content-type": "application/json" },
    });
  },
};
