// System B market reads shared by the directory, portfolio and status endpoints.
// A market's source chain comes from its Arithmos token (sourceChainId); every source read goes to
// that chain's vetted public RPCs and that chain's vault (read from the hub gateway).

import { rpcRequest } from "./rpc-client.mjs";
import { lookupPonsMarket } from "./market-api.mjs";
import { getActiveChainVaults } from "./system-b-api.mjs";
import { NATIVE_TOKEN, chainById, officialLabelFor } from "./system-b-chains.mjs";
import { findRobinhoodAllowlistedAsset } from "./robinhood-asset-allowlist.mjs";

/**
 * Display label for a token: official/Ondo labels from the chain registry first, then
 * Robinhood's own sources (tokenized stock on the reviewed allowlist, or a PonsFamily launch).
 */
export function marketLabelFor(chainId, token, { ponsVersion = null, symbol = null } = {}) {
  const official = officialLabelFor(chainId, token, symbol);
  if (official || Number(chainId) !== 4663) return official;
  const asset = findRobinhoodAllowlistedAsset(token);
  if (asset?.kind === "robinhood-stock") return { label: "stock", text: "Robinhood stock" };
  if (ponsVersion) return { label: "launchpad", text: `PonsFamily · V${ponsVersion}` };
  return null;
}

export const isSystemB = (env = process.env) => String(env.ARITHMOS_SYSTEM || "").toUpperCase() === "B";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PRICE_CACHE_MS = 2 * 60_000;
// A failed lookup is retried sooner, so one provider outage does not hide prices for long.
const PRICE_MISS_CACHE_MS = 30_000;
const PRICE_TIMEOUT_MS = 5_000;
const priceCache = new Map();

// GeckoTerminal network ids and CoinGecko asset platforms, per chain (price fallbacks).
const GECKO = {
  1: { network: "eth", platform: "ethereum" },
  4663: { network: "robinhood" },
  56: { network: "bsc", platform: "binance-smart-chain" },
  8453: { network: "base", platform: "base" },
  42161: { network: "arbitrum", platform: "arbitrum-one" },
  137: { network: "polygon_pos", platform: "polygon-pos" },
  43114: { network: "avax", platform: "avalanche" },
  10: { network: "optimism", platform: "optimistic-ethereum" },
  999: { network: "hyperevm", platform: "hyperevm" },
  143: { network: "monad", platform: "monad" },
  5000: { network: "mantle", platform: "mantle" },
  59144: { network: "linea", platform: "linea" },
  534352: { network: "scroll", platform: "scroll" },
  100: { network: "xdai", platform: "xdai" },
  25: { network: "cro", platform: "cronos" },
  98866: { network: "plume", platform: "plume-network" },
  34443: { network: "mode", platform: "mode" },
  57073: { network: "ink", platform: "ink" },
};
// CoinGecko coin ids for native coins, by symbol. ETH is the same asset on every chain.
const NATIVE_COINGECKO_IDS = {
  ETH: "ethereum",
  BNB: "binancecoin",
  POL: "polygon-ecosystem-token",
  AVAX: "avalanche-2",
  HYPE: "hyperliquid",
  MON: "monad",
  MNT: "mantle",
  XDAI: "xdai",
  CRO: "crypto-com-chain",
  PLUME: "plume",
};

// DEX Screener chain slugs and each chain's wrapped native token (used to price the native coin).
const DEX = {
  1: { slug: "ethereum", wrappedNative: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
  4663: { slug: "robinhood", wrappedNative: "0x0bd7d308f8e1639fab988df18a8011f41eacad73" },
  56: { slug: "bsc", wrappedNative: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" },
  8453: { slug: "base", wrappedNative: "0x4200000000000000000000000000000000000006" },
  42161: { slug: "arbitrum", wrappedNative: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1" },
  137: { slug: "polygon", wrappedNative: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270" },
  43114: { slug: "avalanche", wrappedNative: "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7" },
  10: { slug: "optimism", wrappedNative: "0x4200000000000000000000000000000000000006" },
  999: { slug: "hyperevm", wrappedNative: "0x5555555555555555555555555555555555555555" },
  143: { slug: "monad" },
  5000: { slug: "mantle", wrappedNative: "0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8" },
  59144: { slug: "linea", wrappedNative: "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f" },
  534352: { slug: "scroll", wrappedNative: "0x5300000000000000000000000000000000000004" },
  100: { slug: "gnosischain", wrappedNative: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d" },
  25: { slug: "cronos", wrappedNative: "0x5C7F8A570d578ED84E63fdFA7b1eE72dEae1AE23" },
  98866: { slug: "plume" },
  34443: { slug: "mode", wrappedNative: "0x4200000000000000000000000000000000000006" },
  57073: { slug: "ink", wrappedNative: "0x4200000000000000000000000000000000000006" },
};
// Logos for native coins and official stablecoins, by symbol. The same asset shows the same
// logo on every chain (USDG on Ethereum uses the USDG logo, ETH on Robinhood the ETH logo).
const OFFICIAL_LOGOS = {
  ETH: "/icons/tokens/ETH.svg",
  WETH: "/icons/tokens/ETH.svg",
  USDC: "/icons/tokens/USDC.svg",
  USDT: "/icons/tokens/USDT.svg",
  USDT0: "/icons/tokens/USDT.svg",
  KBTC: "/icons/tokens/kBTC.svg",
  // SpaceX logo by ticker from stockscan.io, as Markets uses for other stocks.
  WSPCXX: "https://storage.googleapis.com/files.stockscan.io/icons-stock/SPCX.webp",
  USDG: "https://424565.fs1.hubspotusercontent-na1.net/hubfs/424565/GDN_USDG_Token_32x32.png",
  BNB: "/icons/tokens/BNB.svg",
  AVAX: "/icons/tokens/AVAX.svg",
  POL: "/icons/tokens/POL.svg",
};
export function officialLogoFor(symbol) {
  const key = String(symbol || "").replace(/₮/g, "T").replace(/[^0-9a-z]/gi, "").toUpperCase();
  return OFFICIAL_LOGOS[key] ?? null;
}

const ARTWORK_HOSTS = new Set(["cdn.dexscreener.com", "ipfs.io", "dbk-vercel.vercel.app", "assets.coingecko.com"]);

const word = (address) => address.slice(2).toLowerCase().padStart(64, "0");

/** One JSON-RPC call on a source chain, falling back across its vetted public RPCs. */
export async function sourceRpc(fetchImpl, env, chainId, method, params) {
  const chain = chainById(Number(chainId));
  if (!chain) throw new Error("Unsupported source chain.");
  const urls = chain.key === "robinhood" && env.ROBINHOOD_RPC_URL ? [env.ROBINHOOD_RPC_URL, ...chain.rpcUrls] : chain.rpcUrls;
  let lastError;
  for (const url of urls) {
    try {
      return await rpcRequest(fetchImpl, url, method, params, { env, timeoutMs: 8_000, attempts: 2, isValid: (payload) => "result" in payload });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error(`${chain.name} RPC unavailable.`);
}

export async function sourceBalanceOf(fetchImpl, env, chainId, token, owner) {
  if (token.toLowerCase() === NATIVE_TOKEN.toLowerCase()) {
    return BigInt(await sourceRpc(fetchImpl, env, chainId, "eth_getBalance", [owner, "latest"]));
  }
  return BigInt(await sourceRpc(fetchImpl, env, chainId, "eth_call", [{ to: token, data: `0x70a08231${word(owner)}` }, "latest"]));
}

export async function sourceVaultFor(chainId, { env = process.env, fetchImpl = fetch } = {}) {
  const vaults = await getActiveChainVaults({ env, fetchImpl });
  return vaults[Number(chainId)] || null;
}

/** Accepts a market token's on-chain metadata under System B rules. */
export function validSystemBMetadata({ sourceChainId, decimals }) {
  const chain = chainById(Number(sourceChainId));
  return Boolean(chain && chain.status !== "coming-soon" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 36);
}

function artwork(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && ARTWORK_HOSTS.has(parsed.hostname) && !parsed.username ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const positivePrice = (value) => {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : null;
};

async function getJson(fetchImpl, url, headers = {}) {
  const response = await fetchImpl(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(PRICE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function coingeckoBase(env) {
  if (env.COINGECKO_PRO_API_KEY) return { url: "https://pro-api.coingecko.com/api/v3", headers: { "x-cg-pro-api-key": env.COINGECKO_PRO_API_KEY } };
  return { url: "https://api.coingecko.com/api/v3", headers: env.COINGECKO_API_KEY ? { "x-cg-demo-api-key": env.COINGECKO_API_KEY } : {} };
}

/** DEX Screener: the most liquid pair that holds the token. */
async function dexScreenerPrice(fetchImpl, slug, token) {
  const pairs = await getJson(fetchImpl, `https://api.dexscreener.com/token-pairs/v1/${slug}/${token}`);
  const wanted = token.toLowerCase();
  const best = (Array.isArray(pairs) ? pairs : [])
    .filter((pair) => pair?.chainId === slug)
    .map((pair) => {
      const base = pair.baseToken?.address?.toLowerCase();
      const quote = pair.quoteToken?.address?.toLowerCase();
      const priceUsd = Number(pair.priceUsd);
      const priceNative = Number(pair.priceNative);
      const liquidityUsd = Number(pair.liquidity?.usd ?? 0);
      const price = base === wanted ? priceUsd : quote === wanted && priceNative > 0 ? priceUsd / priceNative : Number.NaN;
      if (!Number.isFinite(price) || price <= 0 || !(liquidityUsd > 0)) return null;
      return { price, liquidityUsd, image: base === wanted ? artwork(pair.info?.imageUrl) : null };
    })
    .filter(Boolean)
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0];
  return best ? { priceUsd: best.price, imageUrl: best.image, source: "DEX Screener" } : null;
}

/** GeckoTerminal public API: on-chain price from the token's pools. */
async function geckoTerminalPrice(fetchImpl, network, token) {
  const body = await getJson(fetchImpl, `https://api.geckoterminal.com/api/v2/simple/networks/${network}/token_price/${token.toLowerCase()}`, { accept: "application/json;version=20230302" });
  const prices = body?.data?.attributes?.token_prices ?? {};
  const price = positivePrice(prices[token.toLowerCase()] ?? Object.values(prices)[0]);
  return price ? { priceUsd: price, imageUrl: null, source: "GeckoTerminal" } : null;
}

/** CoinGecko: listed tokens by contract, or native coins by coin id. */
async function coingeckoTokenPrice(fetchImpl, env, platform, token) {
  const { url, headers } = coingeckoBase(env);
  const body = await getJson(fetchImpl, `${url}/simple/token_price/${platform}?contract_addresses=${token.toLowerCase()}&vs_currencies=usd`, headers);
  const price = positivePrice(body?.[token.toLowerCase()]?.usd);
  return price ? { priceUsd: price, imageUrl: null, source: "CoinGecko" } : null;
}

async function coingeckoCoinPrice(fetchImpl, env, coinId) {
  const { url, headers } = coingeckoBase(env);
  const body = await getJson(fetchImpl, `${url}/simple/price?ids=${coinId}&vs_currencies=usd`, headers);
  const price = positivePrice(body?.[coinId]?.usd);
  return price ? { priceUsd: price, imageUrl: null, source: "CoinGecko" } : null;
}

/**
 * USD price for a source-chain token. Tries DEX Screener, then GeckoTerminal, then CoinGecko;
 * the first provider that answers with a price wins, so one failing provider does not hide it.
 * Native coins also fall back to the same coin's price on its home chain (ETH on any chain).
 */
export async function tokenPriceUsd({ fetchImpl = fetch, env = process.env, chainId, token, nativeSymbol = null }) {
  const native = token.toLowerCase() === NATIVE_TOKEN.toLowerCase();
  const dex = DEX[chainId];
  const gecko = GECKO[chainId];
  const lookupToken = native ? dex?.wrappedNative : token;
  const coinId = native ? NATIVE_COINGECKO_IDS[String(nativeSymbol || "").toUpperCase()] : null;
  const key = `${chainId}:${(lookupToken || nativeSymbol || token).toLowerCase()}`;
  const hit = priceCache.get(key);
  if (hit && Date.now() - hit.at < (hit.value ? PRICE_CACHE_MS : PRICE_MISS_CACHE_MS)) return hit.value;

  const attempts = [];
  if (dex && lookupToken) attempts.push(() => dexScreenerPrice(fetchImpl, dex.slug, lookupToken));
  if (gecko?.network && lookupToken) attempts.push(() => geckoTerminalPrice(fetchImpl, gecko.network, lookupToken));
  if (coinId) attempts.push(() => coingeckoCoinPrice(fetchImpl, env, coinId));
  if (!native && gecko?.platform) attempts.push(() => coingeckoTokenPrice(fetchImpl, env, gecko.platform, token));
  if (native && String(nativeSymbol || "").toUpperCase() === "ETH" && chainId !== 1) {
    attempts.push(() => dexScreenerPrice(fetchImpl, DEX[1].slug, DEX[1].wrappedNative));
  }

  let value = null;
  for (const attempt of attempts) {
    try {
      value = await attempt();
    } catch {
      value = null;
    }
    if (value) break;
  }
  if (priceCache.size > 5_000) priceCache.clear();
  priceCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Verification and display data for one System B market.
 * Verified means the source chain's vault maps the source token to the same market ID that the
 * Arithmos factory and token report (checked by the caller before this).
 */
export async function describeSystemBMarket({ fetchImpl = fetch, env = process.env, sourceChainId, sourceToken, marketId, symbol }) {
  const chainId = Number(sourceChainId);
  const chain = chainById(chainId);
  let label = marketLabelFor(chainId, sourceToken, { symbol });
  const base = {
    sourceChainId: chainId,
    sourceChainName: chain?.name ?? `Chain ${chainId}`,
    sourceExplorer: chain?.explorer ?? null,
    native: sourceToken.toLowerCase() === NATIVE_TOKEN.toLowerCase(),
    label,
  };
  let verified = false;
  let verificationReason = null;
  try {
    const vault = await sourceVaultFor(chainId, { env, fetchImpl });
    if (!vault) {
      verificationReason = `${base.sourceChainName} is not active on Arithmos.`;
    } else {
      const mapped = await sourceRpc(fetchImpl, env, chainId, "eth_call", [{ to: vault, data: `0x69b62bd3${word(sourceToken)}` }, "latest"]);
      verified = typeof mapped === "string" && mapped.toLowerCase() === marketId.toLowerCase();
      if (!verified) verificationReason = `The ${base.sourceChainName} vault does not map this token to the market.`;
    }
  } catch {
    verificationReason = `${base.sourceChainName} verification is temporarily unavailable.`;
  }

  let priceUsd = null;
  let imageUrl = null;
  let listingUrl = null;
  let sourceLabel = label?.text ?? null;
  if (chainId === 4663 && !base.native) {
    // Robinhood keeps its reviewed allowlist / PonsFamily metadata (price, logo, listing link).
    const lookup = await lookupPonsMarket(sourceToken, { fetchImpl, env }).catch(() => null);
    const candidate = lookup?.payload?.status === "eligible" ? lookup.payload.candidate : null;
    if (candidate) {
      if (!label && candidate.sourceKind === "pons") label = marketLabelFor(chainId, sourceToken, { ponsVersion: candidate.registrationVersion });
      priceUsd = candidate.priceUsd ?? null;
      imageUrl = candidate.imageUrl ?? null;
      listingUrl = candidate.listingUrl ?? null;
      sourceLabel = sourceLabel ?? candidate.sourceLabel ?? null;
    }
  }
  let priceSource = priceUsd !== null ? "DEX Screener" : null;
  if (priceUsd === null) {
    const quote = await tokenPriceUsd({ fetchImpl, env, chainId, token: sourceToken, nativeSymbol: chain?.native?.symbol });
    priceUsd = quote?.priceUsd ?? null;
    priceSource = quote?.source ?? null;
    imageUrl = imageUrl ?? quote?.imageUrl ?? null;
  }
  if (!listingUrl && chain?.explorer && !base.native) listingUrl = `${chain.explorer}/token/${sourceToken}`;
  // Native coins and official tokens always use their own logo, not a DEX pair image.
  if (base.native || label?.label === "official") imageUrl = officialLogoFor(base.native ? chain?.native.symbol : symbol) ?? imageUrl;
  return {
    ...base,
    label,
    verified,
    verificationReason,
    priceUsd: verified ? priceUsd : null,
    priceSource: verified && priceUsd ? priceSource : null,
    imageUrl,
    listingUrl,
    sourceKind: label?.label ?? null,
    sourceLabel,
    wrapper: null,
  };
}

export const isAddress = (value) => typeof value === "string" && ADDRESS.test(value);
