// Read-only Arithmos RPC proxy for the Markets web app.
// The browser cannot hold the Markets RPC access key, so its Arithmos reads go through
// this endpoint, which adds the key server-side. Only read methods are forwarded, and a
// per-client budget keeps the endpoint from becoming an unlimited public RPC.
import { rpcAccessHeaders } from "./rpc-client.mjs";
import { chainById } from "./system-b-chains.mjs";

const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
// Browser reads of Robinhood Chain also go through the server (still the public Robinhood
// RPC), so a user's own IP limit or a dropped browser request does not break balances.
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const READ_CACHE_MS = 3_000;
const readCache = new Map();
const READ_METHODS = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_getBalance",
  "eth_getCode",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getBlockByNumber",
  "eth_getLogs",
  "eth_gasPrice",
  "eth_estimateGas",
  "net_version",
]);
const MAX_BATCH = 10;
const BUDGET_PER_MINUTE = 600;
const buckets = new Map();

function clientKey(headers, remoteAddress) {
  const forwarded = typeof headers["x-forwarded-for"] === "string" ? headers["x-forwarded-for"].split(",").at(-1)?.trim() : "";
  return forwarded || remoteAddress || "unknown";
}

function takeBudget(key, cost, now = Date.now()) {
  const bucket = buckets.get(key) ?? { tokens: BUDGET_PER_MINUTE, at: now };
  bucket.tokens = Math.min(BUDGET_PER_MINUTE, bucket.tokens + ((now - bucket.at) / 60_000) * BUDGET_PER_MINUTE);
  bucket.at = now;
  if (buckets.size > 10_000) buckets.clear();
  if (bucket.tokens < cost) {
    buckets.set(key, bucket);
    return false;
  }
  bucket.tokens -= cost;
  buckets.set(key, bucket);
  return true;
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/// Returns { statusCode, payload } for a parsed JSON-RPC body (single call or batch).
export function proxyArithmosRpc(options = {}) {
  return proxyRpc({ ...options, target: "arithmos" });
}

export function proxyRobinhoodRpc(options = {}) {
  return proxyRpc({ ...options, target: "robinhood" });
}

/** Read-only proxy for any System B catalog chain (vetted public RPCs only). */
export function proxySourceChainRpc(chainId, options = {}) {
  const chain = chainById(Number(chainId));
  if (!chain || chain.status === "coming-soon") {
    return Promise.resolve({ statusCode: 404, payload: rpcError(null, -32601, "Unsupported chain.") });
  }
  const env = options.env ?? process.env;
  const urls = chain.key === "robinhood" && env.ROBINHOOD_RPC_URL ? [env.ROBINHOOD_RPC_URL, ...chain.rpcUrls] : chain.rpcUrls;
  return proxyRpc({ ...options, target: `chain-${chain.chainId}`, urls, chainName: chain.name });
}

async function proxyRpc({ body, headers = {}, remoteAddress = "", env = process.env, fetchImpl = fetch, target = "arithmos", urls: chainUrls, chainName: givenName } = {}) {
  const calls = Array.isArray(body) ? body : [body];
  if (calls.length === 0 || calls.length > MAX_BATCH) {
    return { statusCode: 400, payload: rpcError(null, -32600, `Send between 1 and ${MAX_BATCH} calls.`) };
  }
  for (const call of calls) {
    if (!call || typeof call !== "object" || call.jsonrpc !== "2.0" || typeof call.method !== "string") {
      return { statusCode: 400, payload: rpcError(call?.id, -32600, "Invalid JSON-RPC request.") };
    }
    if (!READ_METHODS.has(call.method)) {
      return { statusCode: 403, payload: rpcError(call.id, -32601, `Method ${call.method} is not available on this endpoint.`) };
    }
  }
  if (!takeBudget(clientKey(headers, remoteAddress), calls.length)) {
    return { statusCode: 429, payload: rpcError(null, -32005, "Too many requests. Try again in a moment.") };
  }
  const urls = chainUrls?.length ? chainUrls : [target === "robinhood"
    ? env.ROBINHOOD_RPC_URL || DEFAULT_ROBINHOOD_RPC_URL
    : env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL];
  const chainName = givenName ?? (target === "robinhood" ? "Robinhood" : "Arithmos");
  // Identical balance reads within a few seconds share one upstream call.
  const cacheKey = `${target}:${JSON.stringify(Array.isArray(body) ? body.map(call => [call.method, call.params]) : [body.method, body.params])}`;
  const cached = readCache.get(cacheKey);
  if (cached && Date.now() - cached.at < READ_CACHE_MS) {
    const withIds = Array.isArray(body)
      ? cached.payload.map((entry, index) => ({ ...entry, id: body[index]?.id ?? null }))
      : { ...cached.payload, id: body.id ?? null };
    return { statusCode: 200, payload: withIds };
  }
  let lastStatus = 502;
  const attempts = Math.max(3, urls.length);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 250 * 2 ** Math.min(attempt - 1, 2)));
    const url = urls[attempt % urls.length];
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", ...rpcAccessHeaders(url, env) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      lastStatus = response.status;
      if (response.status === 429 || response.status >= 500) continue;
      const payload = await response.json();
      const entries = Array.isArray(payload) ? payload : [payload];
      const transient = entries.some(entry => entry?.error && /backend|timeout|unavailable|rate|too many/i.test(String(entry.error.message ?? "")));
      if (transient && attempt < attempts - 1) continue;
      if (response.ok && !entries.some(entry => entry?.error)) {
        if (readCache.size > 5_000) readCache.clear();
        readCache.set(cacheKey, { at: Date.now(), payload });
      }
      return { statusCode: response.status, payload };
    } catch {
      lastStatus = 502;
    }
  }
  return { statusCode: lastStatus === 429 ? 429 : 502, payload: rpcError(null, -32000, `The ${chainName} RPC did not answer. Try again in a moment.`) };
}
