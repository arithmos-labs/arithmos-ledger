// Shared JSON-RPC client for the portal server.
// - Retries transient failures (network errors, timeouts, 429/5xx, upstream "backend" errors)
//   with a short backoff, so a single RPC hiccup does not disable Markets features.
// - Sends the Arithmos Markets RPC access key only to the Arithmos RPC host, never to other RPCs.

export const RPC_ACCESS_KEY_HEADER = "x-arithmos-rpc-key";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const TRANSIENT_RPC_MESSAGE = /backend|timeout|timed out|unavailable|rate limit|too many|temporar|overload|header not found/i;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function hostOf(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/// Headers to add for a request to `url`: the access key only when `url` is the Arithmos RPC.
export function rpcAccessHeaders(url, env = process.env) {
  const key = String(env.ARITHMOS_RPC_ACCESS_KEY ?? "").trim();
  if (key.length < 32) return {};
  const arithmosHost = hostOf(env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL);
  return arithmosHost && hostOf(url) === arithmosHost ? { [RPC_ACCESS_KEY_HEADER]: key } : {};
}

export function isTransientRpcError(error) {
  return Boolean(error?.transient);
}

function transientError(message) {
  const error = new Error(message);
  error.transient = true;
  return error;
}

/// One JSON-RPC call with retries for transient failures. Returns `payload.result`.
/// `isValid(payload)` decides whether a non-error payload is acceptable.
export async function rpcRequest(fetchImpl, url, method, params, {
  timeoutMs = 8_000,
  attempts = 3,
  env = process.env,
  isValid = payload => "result" in payload,
  label = "RPC",
} = {}) {
  let lastError = new Error(`${label} ${method} failed.`);
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
    if (attempt > 0) await sleep(250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 100));
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", ...rpcAccessHeaders(url, env) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      lastError = transientError(`${label} ${method} could not be reached.`);
      continue;
    }
    if (!response?.ok) {
      const status = response?.status ?? 0;
      lastError = TRANSIENT_HTTP_STATUSES.has(status)
        ? transientError(`${label} returned HTTP ${status}.`)
        : new Error(`${label} returned HTTP ${status}.`);
      if (lastError.transient) continue;
      throw lastError;
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      lastError = transientError(`${label} ${method} returned invalid JSON.`);
      continue;
    }
    if (payload?.error) {
      const message = String(payload.error?.message ?? "");
      const code = Number(payload.error?.code);
      if (code === -32005 || (code === -32000 && TRANSIENT_RPC_MESSAGE.test(message)) || TRANSIENT_RPC_MESSAGE.test(message)) {
        lastError = transientError(`${label} ${method} failed temporarily.`);
        continue;
      }
      throw new Error(`${label} ${method} failed.`);
    }
    if (!payload || typeof payload !== "object" || !isValid(payload)) throw new Error(`${label} ${method} failed.`);
    return payload.result;
  }
  throw lastError;
}
