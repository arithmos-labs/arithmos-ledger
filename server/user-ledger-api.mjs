const MAX_RESPONSE_BYTES = 16 * 1024;

function relayConfiguration(env) {
  const urlValue = env.ARITHMOS_MARKET_RELAYER_URL || "";
  const token = env.ARITHMOS_MARKET_USER_API_TOKEN || "";
  if (!urlValue || token.length < 32) return null;
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return null;
  }
  return { baseUrl: url.toString().replace(/\/$/, ""), token };
}

async function relayMarketTransaction({
  endpoint,
  body,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { statusCode: 400, payload: { status: "invalid", error: "Request body must be a JSON object." } };
  }
  const config = relayConfiguration(env);
  if (!config) {
    return {
      statusCode: 503,
      payload: { status: "not-configured", error: "Ledger relayer is not configured." },
    };
  }

  try {
    const upstream = await fetchImpl(`${config.baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35_000),
    });
    const contentLength = Number(upstream.headers?.get?.("content-length") || 0);
    if (contentLength > MAX_RESPONSE_BYTES) {
      return { statusCode: 502, payload: { status: "unavailable", error: "Transaction service response was too large." } };
    }
    const text = await upstream.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return { statusCode: 502, payload: { status: "unavailable", error: "Transaction service response was too large." } };
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return { statusCode: 502, payload: { status: "unavailable", error: "Transaction service returned invalid JSON." } };
    }
    return {
      statusCode: [200, 207, 400, 401, 409, 422, 503].includes(upstream.status) ? upstream.status : 502,
      payload,
    };
  } catch {
    return { statusCode: 503, payload: { status: "unavailable", error: "Ledger relayer could not be reached." } };
  }
}

export function relayUserLedgerSetup(options = {}) {
  return relayMarketTransaction({ ...options, endpoint: "/transactions/user-ledger" });
}

export function relayNativeFaucetClaim(options = {}) {
  return relayMarketTransaction({ ...options, endpoint: "/transactions/faucet/claim" });
}

export function getMarketRegistrationAttestations(options = {}) {
  return relayMarketTransaction({ ...options, endpoint: "/transactions/market-registration-attestations" });
}

export function relayUserAction(options = {}) {
  return relayMarketTransaction({ ...options, endpoint: "/transactions/user-action" });
}
