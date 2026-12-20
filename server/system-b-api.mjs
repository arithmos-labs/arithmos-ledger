// System B web API helpers (multi-chain).
//
//   getChainsOverview()          active chains (read from the hub) + chains users can activate
//   lookupTokenAcrossChains(a)   which supported chains have contract code at address `a`
//   getMarketCandidate(id, a)    Factory candidate for token `a` on chain `id` (listing hash,
//                                version, labels, registration status)
//   relayer/activator proxies    relay-fee quote, release proof, activation quote/request/status
//
// Source-chain reads use the vetted public RPCs from system-b-chains.mjs; Arithmos reads use
// the Markets RPC with its access key.

import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, parseAbi, toBytes } from "viem";
import { rpcRequest } from "./rpc-client.mjs";
import {
  ACTIVATABLE_CHAINS,
  NATIVE_TOKEN,
  SUPPORTED_CHAINS,
  chainById,
  officialLabelFor,
} from "./system-b-chains.mjs";
import { marketLabelFor } from "./system-b-markets.mjs";
import {
  ROBINHOOD_ALLOWLIST_LISTING_DOMAIN,
  ROBINHOOD_ALLOWLIST_REGISTRATION_VERSION,
  arithmosMarketName,
  findRobinhoodAllowlistedAsset,
} from "./robinhood-asset-allowlist.mjs";

export const OPEN_LISTING_VERSION = 4;
export const NATIVE_LISTING_VERSION = 5;
export const OPEN_LISTING_DOMAIN = "ARITHMOS_SYSTEM_B_OPEN_LISTING_V1";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const ZERO = "0x0000000000000000000000000000000000000000";
const ZERO_HASH = `0x${"0".repeat(64)}`;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const gatewayAbi = parseAbi([
  "function getSourceChainIds() view returns (uint256[])",
  "function sourceVaultByChain(uint256) view returns (address)",
]);
const vaultAbi = parseAbi(["function marketIdByToken(address) view returns (bytes32)"]);
const marketFactoryAbi = parseAbi([
  "function marketIdForSource(uint256,address) view returns (bytes32)",
  "function marketTokenById(bytes32) view returns (address)",
]);
const MARKET_CREATED_TOPIC = keccak256(toBytes("MarketCreated(bytes32,uint256,address,address,string,string,uint8)"));
const tokenAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);
const textHash = (value) => keccak256(toBytes(value));

/** Must stay byte-identical to the attestors' hashOpenListing (parity-tested). */
export function hashOpenListing({ chainId, token, name, symbol, decimals }) {
  return keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }],
    [textHash(OPEN_LISTING_DOMAIN), BigInt(chainId), getAddress(token), textHash(name), textHash(symbol), decimals],
  ));
}

/** Must stay byte-identical to the attestors' hashRobinhoodAllowlistListing (parity-tested). */
export function hashRobinhoodAllowlistListing({ token, name, symbol, decimals }) {
  return keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }],
    [textHash(ROBINHOOD_ALLOWLIST_LISTING_DOMAIN), getAddress(token), textHash(name), textHash(symbol), decimals],
  ));
}

const cache = new Map();
async function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await load();
  if (cache.size > 5_000) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

async function callOn(fetchImpl, urls, env, to, abi, functionName, args = []) {
  let lastError;
  for (const url of urls) {
    try {
      const result = await rpcRequest(fetchImpl, url, "eth_call", [{ to, data: encodeFunctionData({ abi, functionName, args }) }, "latest"], { env, attempts: 2, timeoutMs: 6_000 });
      const decoded = decodeFunctionResult({ abi, functionName, data: result });
      const outputs = abi.find((item) => item.name === functionName)?.outputs ?? [];
      return outputs.length === 1 ? [decoded] : decoded;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("RPC unavailable.");
}

async function codeOn(fetchImpl, urls, env, address) {
  for (const url of urls) {
    try {
      return await rpcRequest(fetchImpl, url, "eth_getCode", [address, "latest"], { env, attempts: 2, timeoutMs: 6_000 });
    } catch {
      // next RPC
    }
  }
  return null;
}

const arithmosUrls = (env) => [env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL];

function publicChain(chain) {
  return {
    chainId: chain.chainId,
    key: chain.key,
    name: chain.name,
    native: chain.native,
    explorer: chain.explorer,
    rpcUrls: chain.rpcUrls,
    officialTokens: (chain.officialTokens || []).map((token) => ({ address: token.address, symbol: token.symbol, decimals: token.decimals })),
    launchpads: (chain.launchpads || []).map((pad) => ({ key: pad.key, label: pad.label, url: pad.url })),
  };
}

/** Active chain IDs straight from the hub (gateway registry). */
let lastFreshRead = 0;
export async function getActiveChainVaults({ env = process.env, fetchImpl = fetch, fresh = false } = {}) {
  const gateway = env.ARITHMOS_MARKET_GATEWAY_ADDRESS;
  if (!ADDRESS.test(gateway || "")) return {};
  // A fresh read (right after an activation) drops the cached list, at most once every few seconds.
  if (fresh && Date.now() - lastFreshRead > 3_000) {
    lastFreshRead = Date.now();
    cache.delete(`active:${gateway}`);
  }
  return cached(`active:${gateway}`, 60_000, async () => {
    const [ids] = await callOn(fetchImpl, arithmosUrls(env), env, gateway, gatewayAbi, "getSourceChainIds");
    const entries = await Promise.all(ids.map(async (id) => {
      const [vault] = await callOn(fetchImpl, arithmosUrls(env), env, gateway, gatewayAbi, "sourceVaultByChain", [id]);
      return [Number(id), getAddress(vault)];
    }));
    const vaults = Object.fromEntries(entries);
    // Integer keys lose insertion order, so the activation order is kept separately.
    Object.defineProperty(vaults, "order", { value: entries.map(([id]) => id), enumerable: false });
    return vaults;
  });
}

/**
 * Display order of chains everywhere: Robinhood, then Ethereum, then the rest in
 * activation order. Unknown chains go last.
 */
export function chainRank(chainId, order = []) {
  const id = Number(chainId);
  if (id === 4663) return 0;
  if (id === 1) return 1;
  const index = order.indexOf(id);
  return index < 0 ? 10_000 : 2 + index;
}

/** Case-insensitive match of a search string against a market's symbol, name or addresses. */
export function marketMatches(item, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return [item.symbol, item.name, item.arithmosSymbol, item.sourceToken, item.marketToken]
    .some((value) => typeof value === "string" && value.toLowerCase().includes(q));
}

export async function getChainsOverview({ env = process.env, fetchImpl = fetch, fresh = false } = {}) {
  const vaults = await getActiveChainVaults({ env, fetchImpl, fresh });
  const active = SUPPORTED_CHAINS.filter((chain) => vaults[chain.chainId])
    .sort((a, b) => chainRank(a.chainId, vaults.order) - chainRank(b.chainId, vaults.order))
    .map((chain) => ({ ...publicChain(chain), vault: vaults[chain.chainId] }));
  const available = ACTIVATABLE_CHAINS.filter((chain) => !vaults[chain.chainId]).map(publicChain);
  return { statusCode: 200, payload: { active, available, moreComingSoon: true } };
}

/** Lists supported chains where `address` has contract code (or the native sentinel). */
export async function lookupTokenAcrossChains(address, { env = process.env, fetchImpl = fetch } = {}) {
  if (!ADDRESS.test(address || "")) return { statusCode: 400, payload: { status: "invalid", error: "Enter a valid contract address." } };
  const token = getAddress(address);
  const vaults = await getActiveChainVaults({ env, fetchImpl }).catch(() => ({}));
  const results = await cached(`lookup:${token}`, 10 * 60_000, async () => {
    const found = await Promise.all(SUPPORTED_CHAINS.map(async (chain) => {
      if (token === getAddress(NATIVE_TOKEN)) return { chain, native: true };
      const code = await codeOn(fetchImpl, chain.rpcUrls, env, token);
      if (!code || code === "0x") return null;
      const [name, symbol, decimals] = await Promise.all(["name", "symbol", "decimals"].map((method) =>
        callOn(fetchImpl, chain.rpcUrls, env, token, tokenAbi, method).then((value) => value[0]).catch(() => null)));
      if (typeof name !== "string" || typeof symbol !== "string" || decimals === null) return null;
      return { chain, name, symbol, decimals: Number(decimals) };
    }));
    return found.filter(Boolean);
  });
  return {
    statusCode: 200,
    payload: {
      status: results.length ? "found" : "not-found",
      address: token,
      matches: results.map((item) => ({
        chainId: item.chain.chainId,
        chainName: item.chain.name,
        active: Boolean(vaults[item.chain.chainId]),
        activatable: item.chain.status === "activatable",
        name: item.native ? item.chain.native.name : item.name,
        symbol: item.native ? item.chain.native.symbol : item.symbol,
        decimals: item.native ? 18 : item.decimals,
        label: marketLabelFor(item.chain.chainId, token, { symbol: item.native ? null : item.symbol }),
      })),
    },
  };
}

/** Factory candidate for one token on one chain. */
export async function getMarketCandidate(chainId, address, { env = process.env, fetchImpl = fetch, lookupPons } = {}) {
  const chain = chainById(chainId);
  if (!chain || chain.status === "coming-soon") return { statusCode: 400, payload: { status: "unsupported", error: "This chain is not supported." } };
  if (!ADDRESS.test(address || "")) return { statusCode: 400, payload: { status: "invalid", error: "Enter a valid contract address." } };
  const token = getAddress(address);
  const vaults = await getActiveChainVaults({ env, fetchImpl });
  const vault = vaults[chain.chainId] || null;
  const isNative = token === getAddress(NATIVE_TOKEN);
  let name;
  let symbol;
  let decimals;
  if (isNative) {
    ({ name, symbol } = chain.native);
    decimals = 18;
  } else {
    const code = await codeOn(fetchImpl, chain.rpcUrls, env, token);
    if (!code || code === "0x") return { statusCode: 404, payload: { status: "not-found", error: `No contract at this address on ${chain.name}.` } };
    [name, symbol, decimals] = await Promise.all(["name", "symbol", "decimals"].map((method) =>
      callOn(fetchImpl, chain.rpcUrls, env, token, tokenAbi, method).then((value) => value[0])));
    decimals = Number(decimals);
  }
  if (!arithmosMarketName(name, symbol)) return { statusCode: 422, payload: { status: "ineligible", error: "The token name or symbol is too long for an Arithmos market." } };

  let listingHash;
  let registrationVersion;
  let listingSource;
  if (isNative) {
    listingHash = hashOpenListing({ chainId: chain.chainId, token, name, symbol, decimals });
    registrationVersion = NATIVE_LISTING_VERSION;
    listingSource = "native";
  } else if (chain.listing === "allowlist") {
    const asset = findRobinhoodAllowlistedAsset(token);
    if (asset) {
      listingHash = hashRobinhoodAllowlistListing({ token, name, symbol, decimals });
      registrationVersion = ROBINHOOD_ALLOWLIST_REGISTRATION_VERSION;
      listingSource = "robinhood-allowlist";
    } else if (lookupPons) {
      const pons = await lookupPons(token);
      if (pons?.payload?.status !== "eligible") return { statusCode: 422, payload: { status: "ineligible", error: "This Robinhood token is not on the reviewed allowlist or PonsFamily." } };
      listingHash = pons.payload.candidate.listingHash;
      registrationVersion = pons.payload.candidate.registrationVersion;
      listingSource = "ponsfamily";
    } else {
      return { statusCode: 422, payload: { status: "ineligible", error: "This Robinhood token is not on the reviewed allowlist." } };
    }
  } else {
    listingHash = hashOpenListing({ chainId: chain.chainId, token, name, symbol, decimals });
    registrationVersion = OPEN_LISTING_VERSION;
    listingSource = "open";
  }

  let registered = false;
  if (vault) {
    const [marketId] = await callOn(fetchImpl, chain.rpcUrls, env, vault, vaultAbi, "marketIdByToken", [token]);
    registered = marketId !== ZERO_HASH;
  }
  const arithmos = registered ? await arithmosMarketFor(chain.chainId, token, { env, fetchImpl }) : null;
  return {
    statusCode: 200,
    payload: {
      status: !vault ? "chain-inactive" : registered ? "registered" : "eligible",
      candidate: {
        chainId: chain.chainId,
        chainName: chain.name,
        chainActive: Boolean(vault),
        vault,
        address: token,
        native: isNative,
        name,
        symbol,
        decimals,
        listingHash,
        registrationVersion,
        listingSource,
        label: marketLabelFor(chain.chainId, token, { ponsVersion: listingSource === "ponsfamily" ? registrationVersion : null, symbol: isNative ? null : symbol }),
        registered,
        arithmos,
      },
    },
  };
}

/**
 * Where the Arithmos side of a registered source market stands: the relayer creates the market
 * token after the source registration is confirmed. Returns the market token and the creation
 * transaction once it exists.
 */
export async function arithmosMarketFor(chainId, token, { env = process.env, fetchImpl = fetch } = {}) {
  const factory = env.ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS;
  if (!factory || !ADDRESS.test(factory)) return { status: "unknown" };
  try {
    const urls = arithmosUrls(env);
    const [marketId] = await callOn(fetchImpl, urls, env, factory, marketFactoryAbi, "marketIdForSource", [BigInt(chainId), token]);
    const [marketToken] = await callOn(fetchImpl, urls, env, factory, marketFactoryAbi, "marketTokenById", [marketId]);
    if (getAddress(marketToken) === ZERO) return { status: "waiting", marketId };
    const transactionHash = await cached(`created:${marketId}`, 24 * 60 * 60_000, async () => {
      const fromBlock = /^\d+$/.test(env.ARITHMOS_MARKET_TOKEN_FACTORY_START_BLOCK || "")
        ? `0x${BigInt(env.ARITHMOS_MARKET_TOKEN_FACTORY_START_BLOCK).toString(16)}` : "0x0";
      for (const url of urls) {
        try {
          const logs = await rpcRequest(fetchImpl, url, "eth_getLogs", [{ address: factory, fromBlock, toBlock: "latest", topics: [MARKET_CREATED_TOPIC, marketId] }], { env, attempts: 2, timeoutMs: 8_000 });
          if (Array.isArray(logs) && logs.length) return logs[0].transactionHash;
        } catch {
          // next RPC
        }
      }
      throw new Error("Creation log not found yet.");
    }).catch(() => null);
    return { status: "created", marketId, marketToken: getAddress(marketToken), transactionHash };
  } catch {
    return { status: "unknown" };
  }
}

function serviceConfig(urlValue, token = "") {
  try {
    const url = new URL(urlValue || "");
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return { base: url.toString().replace(/\/$/, ""), token };
  } catch {
    return null;
  }
}

async function forward(config, method, path, body, fetchImpl) {
  if (!config) return { statusCode: 503, payload: { status: "not-configured", error: "Service is not configured." } };
  try {
    const response = await fetchImpl(`${config.base}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(35_000),
    });
    const text = await response.text();
    if (text.length > 32 * 1024) return { statusCode: 502, payload: { status: "unavailable", error: "Service response was too large." } };
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return { statusCode: 502, payload: { status: "unavailable", error: "Service returned invalid JSON." } };
    }
    return { statusCode: [200, 202, 400, 401, 404, 409, 422, 503].includes(response.status) ? response.status : 502, payload };
  } catch {
    return { statusCode: 503, payload: { status: "unavailable", error: "Service could not be reached." } };
  }
}

const relayer = (env) => serviceConfig(env.ARITHMOS_MARKET_RELAYER_URL, env.ARITHMOS_MARKET_USER_API_TOKEN || "");
const activator = (env) => serviceConfig(env.ARITHMOS_ACTIVATOR_URL);

export function getRelayFeeQuote(chainId, { env = process.env, fetchImpl = fetch } = {}) {
  if (!Number.isSafeInteger(Number(chainId))) return { statusCode: 400, payload: { error: "Provide chainId." } };
  return forward(relayer(env), "GET", `/quotes/relay-fee?chainId=${Number(chainId)}`, null, fetchImpl);
}

export function getReturnReleaseProof(body, { env = process.env, fetchImpl = fetch } = {}) {
  return forward(relayer(env), "POST", "/proofs/return-release", body, fetchImpl);
}

// The app reports each source-chain transaction it sends so the relayer handles it at once
// instead of waiting for its block scan. The relayer reads the receipt from the chain itself.
export function submitRelayTransaction(body, { env = process.env, fetchImpl = fetch } = {}) {
  const chainId = Number(body?.chainId);
  const transactionHash = String(body?.transactionHash || "");
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
    return { statusCode: 400, payload: { status: "invalid", error: "Provide chainId and transactionHash." } };
  }
  return forward(relayer(env), "POST", "/relay/submit", { chainId, transactionHash }, fetchImpl);
}

export function getActivationQuote(chainId, { env = process.env, fetchImpl = fetch } = {}) {
  if (!Number.isSafeInteger(Number(chainId))) return { statusCode: 400, payload: { error: "Provide chainId." } };
  return forward(activator(env), "GET", `/activation/quote?chainId=${Number(chainId)}`, null, fetchImpl);
}

export function requestChainActivation(body, { env = process.env, fetchImpl = fetch } = {}) {
  return forward(activator(env), "POST", "/activation/request", body, fetchImpl);
}

export function getActivationStatus({ chainId, paymentTxHash }, { env = process.env, fetchImpl = fetch } = {}) {
  const query = paymentTxHash ? `paymentTxHash=${encodeURIComponent(paymentTxHash)}` : `chainId=${Number(chainId)}`;
  return forward(activator(env), "GET", `/activation/status?${query}`, null, fetchImpl);
}
