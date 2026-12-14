const MAX_RESPONSE_BYTES = 16 * 1024;
const ALLOWED_FIELDS = new Set([
  "account",
  "actionHash",
  "publicKey",
  "mlDsaSignature",
  "walletSignature",
  "validUntil",
]);

function actionAuthConfiguration(env) {
  const rawUrl = env.ARITHMOS_ACTION_AUTH_URL || "";
  const token = env.ARITHMOS_ACTION_AUTH_API_TOKEN || "";
  if (!rawUrl || token.length < 32) return null;
  try {
    const url = new URL(rawUrl);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return { baseUrl: url.toString().replace(/\/$/, ""), token };
  } catch {
    return null;
  }
}

export async function requestActionAuthorization({
  body,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).some(key => !ALLOWED_FIELDS.has(key))) {
    return { statusCode: 400, payload: { status: "invalid", error: "Only public authorization proof fields are accepted." } };
  }
  const config = actionAuthConfiguration(env);
  if (!config) {
    return { statusCode: 503, payload: { status: "not-configured", error: "Action authorization is not configured." } };
  }
  try {
    const upstream = await fetchImpl(`${config.baseUrl}/v1/authorize-action`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const contentLength = Number(upstream.headers?.get?.("content-length") || 0);
    if (contentLength > MAX_RESPONSE_BYTES) {
      return { statusCode: 502, payload: { status: "unavailable", error: "Authorization service response was too large." } };
    }
    const text = await upstream.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return { statusCode: 502, payload: { status: "unavailable", error: "Authorization service response was too large." } };
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return { statusCode: 502, payload: { status: "unavailable", error: "Authorization service returned invalid JSON." } };
    }
    return {
      statusCode: [200, 400, 401, 422, 429, 503].includes(upstream.status) ? upstream.status : 502,
      payload,
    };
  } catch {
    return { statusCode: 503, payload: { status: "unavailable", error: "Authorization service could not be reached." } };
  }
}
