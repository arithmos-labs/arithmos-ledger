import { lookupPonsMarket } from "./market-api.mjs";
import { rpcRequest } from "./rpc-client.mjs";
import { chainRank, getActiveChainVaults, marketMatches } from "./system-b-api.mjs";
import { describeSystemBMarket, isSystemB, sourceBalanceOf, sourceRpc, sourceVaultFor, validSystemBMetadata } from "./system-b-markets.mjs";

const ROBINHOOD_CHAIN_ID = "0x1237";
const ARITHMOS_CHAIN_ID = "0x76aaea";
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const MAX_PAGE_SIZE = 10;
const MAX_MARKET_COUNT = 10_000n;

const selectors = {
  marketCount: "0xec979082",
  marketIdAt: "0x173d38f6",
  marketTokenById: "0xeeda379a",
  marketIdByToken: "0x69b62bd3",
  isMarketToken: "0x6ddf37e5",
  vaultOf: "0x0709df45",
  sourceToken: "0x5f8aaa69",
  marketId: "0x6ed71ede",
  sourceChainId: "0x1544298e",
  decimals: "0x313ce567",
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  balanceOf: "0x70a08231",
  creatorFeesClaimable: "0xefabef3d",
  claimableBackerFees: "0x780148cb",
  // ArithmosSourceMarketVault.markets(bytes32): (token, creator, ponsVersion, decimals, active, lockedBalance, listingHash)
  markets: "0x7564912b",
};


async function rpc(fetchImpl, url, method, params) {
  return rpcRequest(fetchImpl, url, method, params, { timeoutMs: 8000, attempts: 3, isValid: payload => typeof payload.result === "string" });
}

function addressWord(address) {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function decodeAddress(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/i.test(value)) return null;
  return `0x${value.slice(-40)}`;
}

function decodeString(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]*$/i.test(value) || value.length < 66) return null;
  const data = value.slice(2);
  try {
    const offset = Number(BigInt(`0x${data.slice(0, 64)}`)) * 2;
    if (Number.isSafeInteger(offset) && offset >= 64 && data.length >= offset + 64) {
      const length = Number(BigInt(`0x${data.slice(offset, offset + 64)}`));
      const start = offset + 64;
      const hex = data.slice(start, start + length * 2);
      if (Number.isSafeInteger(length) && hex.length === length * 2) {
        return Buffer.from(hex, "hex").toString("utf8").replace(/\0+$/g, "");
      }
    }
  } catch {
    // Some ERC-20 contracts return bytes32 for name and symbol.
  }
  return Buffer.from(data.slice(0, 64), "hex").toString("utf8").replace(/\0+$/g, "") || null;
}

function rpcAddressCall(fetchImpl, rpcUrl, to, selector, address) {
  return rpc(fetchImpl, rpcUrl, "eth_call", [
    { to, data: `${selector}${addressWord(address)}` },
    "latest",
  ]);
}

function rpcMarketIdCall(fetchImpl, rpcUrl, factory, selector, marketId) {
  return rpc(fetchImpl, rpcUrl, "eth_call", [
    { to: factory, data: `${selector}${marketId.slice(2)}` },
    "latest",
  ]);
}

function pageNumber(value, fallback, max) {
  if (value === undefined || value === null || value === "") return fallback;
  if (!/^\d+$/.test(String(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= max ? number : null;
}

async function mapConcurrent(items, concurrency, mapper) {
  const output = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      output[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return output;
}

// Registered market tokens are immutable (source token, ID, name, symbol, decimals and
// factory registration never change), so their checked metadata is cached per token.
const staticMarketCacheByFetch = new WeakMap();
const marketIndexCacheByFetch = new WeakMap();
const chainCheckCacheByFetch = new WeakMap();
const CHAIN_CHECK_CACHE_MS = 60_000;

function cacheFor(store, fetchImpl) {
  if (typeof fetchImpl !== "function") return new Map();
  return store.get(fetchImpl) ?? store.set(fetchImpl, new Map()).get(fetchImpl);
}

async function readStaticMarket({ fetchImpl, env = process.env, arithmosRpcUrl, factory, marketId, token }) {
  const cache = cacheFor(staticMarketCacheByFetch, fetchImpl);
  const cacheKey = `${factory.toLowerCase()}:${token.toLowerCase()}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.marketId.toLowerCase() === marketId.toLowerCase()) return cached;
  const [
    tokenCode,
    sourceTokenResult,
    tokenMarketId,
    sourceChainIdResult,
    decimalsResult,
    nameResult,
    symbolResult,
    factoryMarketId,
    factoryIsMarket,
  ] = await Promise.all([
    rpc(fetchImpl, arithmosRpcUrl, "eth_getCode", [token, "latest"]),
    rpc(fetchImpl, arithmosRpcUrl, "eth_call", [{ to: token, data: selectors.sourceToken }, "latest"]),
    rpc(fetchImpl, arithmosRpcUrl, "eth_call", [{ to: token, data: selectors.marketId }, "latest"]),
    rpc(fetchImpl, arithmosRpcUrl, "eth_call", [{ to: token, data: selectors.sourceChainId }, "latest"]),
    rpc(fetchImpl, arithmosRpcUrl, "eth_call", [{ to: token, data: selectors.decimals }, "latest"]),
    rpc(fetchImpl, arithmosRpcUrl, "eth_call", [{ to: token, data: selectors.name }, "latest"]),
    rpc(fetchImpl, arithmosRpcUrl, "eth_call", [{ to: token, data: selectors.symbol }, "latest"]),
    rpcAddressCall(fetchImpl, arithmosRpcUrl, factory, selectors.marketIdByToken, token),
    rpcAddressCall(fetchImpl, arithmosRpcUrl, factory, selectors.isMarketToken, token),
  ]);
  const sourceToken = decodeAddress(sourceTokenResult);
  const name = decodeString(nameResult);
  const symbol = decodeString(symbolResult);
  let decimals;
  let sourceChainId;
  try {
    decimals = Number(BigInt(decimalsResult));
    sourceChainId = BigInt(sourceChainIdResult);
  } catch {
    throw new Error("A market token returned invalid chain metadata.");
  }
  if (
    !sourceToken
      || /^0x0{40}$/i.test(sourceToken)
      || tokenMarketId.toLowerCase() !== marketId.toLowerCase()
      || (isSystemB(env) ? !validSystemBMetadata({ sourceChainId, decimals }) : sourceChainId !== 4_663n || decimals !== 18)
      || !name
      || !symbol
      || !/^0x[0-9a-f]+$/i.test(tokenCode)
      || /^0x0*$/i.test(tokenCode)
  ) throw new Error("The market factory returned an inconsistent token mapping.");
  if (factoryMarketId.toLowerCase() !== marketId.toLowerCase() || BigInt(factoryIsMarket) !== 1n) {
    throw new Error("The market token is not registered by the configured factory.");
  }
  const value = { marketId, sourceToken, name, symbol, decimals, sourceChainId: Number(sourceChainId) };
  if (cache.size > 5_000) cache.clear();
  cache.set(cacheKey, value);
  return value;
}

async function readMarket({
  fetchImpl,
  env,
  robinhoodRpcUrl,
  arithmosRpcUrl,
  factory,
  marketId,
  token,
  owner,
  vault,
}) {
  const { sourceToken, name, symbol, decimals, sourceChainId } = await readStaticMarket({ fetchImpl, env, arithmosRpcUrl, factory, marketId, token });
  if (isSystemB(env)) {
    return readSystemBMarket({ fetchImpl, env, arithmosRpcUrl, marketId, token, owner, vault, sourceToken, name, symbol, decimals, sourceChainId });
  }
  const [robinhoodBalanceResult, arithmosBalanceResult] = await Promise.all([
    rpcAddressCall(fetchImpl, robinhoodRpcUrl, sourceToken, selectors.balanceOf, owner),
    vault ? rpcAddressCall(fetchImpl, arithmosRpcUrl, token, selectors.balanceOf, vault) : Promise.resolve(null),
  ]);

  const lookup = await lookupPonsMarket(sourceToken, { fetchImpl, env });
  const sourceVaultAddress = env.ROBINHOOD_MARKET_VAULT_ADDRESS || "";
  let creatorFeesClaimable = null;
  let backerFeesClaimable = null;
  if (ADDRESS_PATTERN.test(sourceVaultAddress)) {
    try {
      const ownerWord = addressWord(owner);
      [creatorFeesClaimable, backerFeesClaimable] = await Promise.all([
        rpc(fetchImpl, robinhoodRpcUrl, "eth_call", [{
          to: sourceVaultAddress,
          data: `${selectors.creatorFeesClaimable}${marketId.slice(2)}${ownerWord}`,
        }, "latest"]),
        rpc(fetchImpl, robinhoodRpcUrl, "eth_call", [{
          to: sourceVaultAddress,
          data: `${selectors.claimableBackerFees}${marketId.slice(2)}${ownerWord}`,
        }, "latest"]),
      ]);
      creatorFeesClaimable = BigInt(creatorFeesClaimable).toString();
      backerFeesClaimable = BigInt(backerFeesClaimable).toString();
    } catch {
      creatorFeesClaimable = null;
      backerFeesClaimable = null;
    }
  }
  const candidate = lookup.payload.status === "eligible" ? lookup.payload.candidate : null;
  const verified = Boolean(
    candidate
      && candidate.marketFactoryStatus === "market-exists"
      && candidate.marketTokenAddress?.toLowerCase() === token.toLowerCase(),
  );
  const verificationReason = verified
    ? null
    : candidate?.marketFactoryStatus === "market-mismatch"
      ? "The Robinhood address and Arithmos market-token mapping do not match."
      : lookup.payload.status === "unsupported"
        ? lookup.payload.message
        : lookup.payload.status === "not-listed"
          ? "This source token is no longer present in the PonsFamily listing."
          : lookup.payload.status === "unavailable"
            ? lookup.payload.message
          : candidate
            ? `The Arithmos market mapping is ${candidate.marketFactoryStatus}.`
            : "Source and DEX verification is temporarily unavailable.";

  return {
    marketId,
    sourceToken,
    marketToken: token,
    // Wrapper markets show the original token name and symbol; the Arithmos token's own symbol
    // (e.g. arithmUSDG) is kept for Ledger balances.
    name: verified && candidate.wrapper ? candidate.name : name,
    symbol: verified && candidate.wrapper ? candidate.symbol : symbol,
    arithmosSymbol: symbol,
    decimals,
    robinhoodBalance: BigInt(robinhoodBalanceResult).toString(),
    arithmosBalance: arithmosBalanceResult === null ? null : BigInt(arithmosBalanceResult).toString(),
    creatorFeesClaimable,
    backerFeesClaimable,
    priceUsd: verified ? candidate.priceUsd : null,
    priceSource: verified ? candidate.priceSource : null,
    imageUrl: verified ? candidate.imageUrl : null,
    listingUrl: verified ? candidate.listingUrl : null,
    sourceKind: candidate?.sourceKind ?? null,
    sourceLabel: candidate?.sourceLabel ?? null,
    wrapper: verified ? candidate.wrapper ?? null : null,
    verified,
    verificationReason,
  };
}

async function readSystemBMarket({ fetchImpl, env, arithmosRpcUrl, marketId, token, owner, vault, sourceToken, name, symbol, decimals, sourceChainId }) {
  const ownerWord = addressWord(owner);
  const sourceVault = await sourceVaultFor(sourceChainId, { env, fetchImpl }).catch(() => null);
  const [sourceBalance, arithmosBalanceResult, fees, described, marketCreator] = await Promise.all([
    sourceBalanceOf(fetchImpl, env, sourceChainId, sourceToken, owner).then(String).catch(() => null),
    vault ? rpcAddressCall(fetchImpl, arithmosRpcUrl, token, selectors.balanceOf, vault) : Promise.resolve(null),
    sourceVault
      ? Promise.all([
        sourceRpc(fetchImpl, env, sourceChainId, "eth_call", [{ to: sourceVault, data: `${selectors.creatorFeesClaimable}${marketId.slice(2)}${ownerWord}` }, "latest"]),
        sourceRpc(fetchImpl, env, sourceChainId, "eth_call", [{ to: sourceVault, data: `${selectors.claimableBackerFees}${marketId.slice(2)}${ownerWord}` }, "latest"]),
      ]).then(([creator, backer]) => [BigInt(creator).toString(), BigInt(backer).toString()]).catch(() => [null, null])
      : Promise.resolve([null, null]),
    describeSystemBMarket({ fetchImpl, env, sourceChainId, sourceToken, marketId, symbol }),
    sourceVault
      ? sourceRpc(fetchImpl, env, sourceChainId, "eth_call", [{ to: sourceVault, data: `${selectors.markets}${marketId.slice(2)}` }, "latest"])
        .then((result) => (typeof result === "string" && result.length >= 2 + 128 ? `0x${result.slice(2 + 64 + 24, 2 + 128)}`.toLowerCase() : null))
        .catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    marketId,
    sourceToken,
    marketToken: token,
    name,
    symbol,
    arithmosSymbol: symbol,
    decimals,
    sourceVault,
    sourceBalance,
    // Kept for older clients: the wallet balance on the market's own source chain.
    robinhoodBalance: sourceBalance ?? "0",
    arithmosBalance: arithmosBalanceResult === null ? null : BigInt(arithmosBalanceResult).toString(),
    creatorFeesClaimable: fees[0],
    backerFeesClaimable: fees[1],
    // True when this wallet created the market on its source chain; null when the vault could not be read.
    isCreator: marketCreator ? marketCreator === owner.toLowerCase() : null,
    ...described,
  };
}

const positive = (value) => {
  try {
    return value !== null && value !== undefined && BigInt(value) > 0n;
  } catch {
    return false;
  }
};

export function isHeld(item) {
  // An unreadable wallet balance (source RPC down) is kept rather than silently hidden.
  if (Object.hasOwn(item, "sourceBalance") && item.sourceBalance === null) return true;
  return positive(item.sourceBalance ?? item.robinhoodBalance) || positive(item.arithmosBalance)
    || positive(item.creatorFeesClaimable) || positive(item.backerFeesClaimable);
}

export async function getMarketPortfolio({
  owner,
  cursor: rawCursor,
  limit: rawLimit,
  chainId: rawChainId = null,
  query = "",
  heldOnly = false,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  const account = typeof owner === "string" ? owner.trim() : "";
  if (!ADDRESS_PATTERN.test(account) || /^0x0{40}$/i.test(account)) {
    return { statusCode: 400, payload: { status: "invalid", message: "Provide a valid connected wallet address." } };
  }

  const cursor = pageNumber(rawCursor, 0, Number.MAX_SAFE_INTEGER);
  const limit = pageNumber(rawLimit, MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  if (cursor === null || limit === null || limit < 1) {
    return { statusCode: 400, payload: { status: "invalid", message: "The portfolio page request is invalid." } };
  }

  const factory = env.ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS || "";
  const userVaultFactory = env.ARITHMOS_USER_VAULT_FACTORY_ADDRESS || "";
  if (!ADDRESS_PATTERN.test(factory) || !ADDRESS_PATTERN.test(userVaultFactory)) {
    return {
      statusCode: 200,
      payload: {
        status: "not-configured",
        items: [],
        nextCursor: null,
        message: "Verified Arithmos market contracts are not configured yet.",
      },
    };
  }

  const robinhoodRpcUrl = env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL;
  const arithmosRpcUrl = env.ARITHMOS_RPC_URL ?? DEFAULT_ARITHMOS_RPC_URL;
  try {
    const chainCache = cacheFor(chainCheckCacheByFetch, fetchImpl);
    const chainKey = `${robinhoodRpcUrl}|${arithmosRpcUrl}|${factory}|${userVaultFactory}`.toLowerCase();
    const chainHit = chainCache.get(chainKey);
    const [robinhoodChainId, arithmosChainId, factoryCode, userVaultFactoryCode] = chainHit && Date.now() - chainHit.at < CHAIN_CHECK_CACHE_MS
      ? chainHit.values
      : await Promise.all([
        isSystemB(env) ? Promise.resolve(ROBINHOOD_CHAIN_ID) : rpc(fetchImpl, robinhoodRpcUrl, "eth_chainId", []),
        rpc(fetchImpl, arithmosRpcUrl, "eth_chainId", []),
        rpc(fetchImpl, arithmosRpcUrl, "eth_getCode", [factory, "latest"]),
        rpc(fetchImpl, arithmosRpcUrl, "eth_getCode", [userVaultFactory, "latest"]),
      ]);
    const chainChecksPass = (isSystemB(env) || robinhoodChainId.toLowerCase() === ROBINHOOD_CHAIN_ID)
      && arithmosChainId.toLowerCase() === ARITHMOS_CHAIN_ID
      && !/^0x0*$/i.test(factoryCode)
      && !/^0x0*$/i.test(userVaultFactoryCode);
    if (chainChecksPass && (!chainHit || Date.now() - chainHit.at >= CHAIN_CHECK_CACHE_MS)) {
      chainCache.set(chainKey, { at: Date.now(), values: [robinhoodChainId, arithmosChainId, factoryCode, userVaultFactoryCode] });
    }
    if (
      (!isSystemB(env) && robinhoodChainId.toLowerCase() !== ROBINHOOD_CHAIN_ID)
        || arithmosChainId.toLowerCase() !== ARITHMOS_CHAIN_ID
        || /^0x0*$/i.test(factoryCode)
        || /^0x0*$/i.test(userVaultFactoryCode)
    ) {
      return {
        statusCode: 503,
        payload: { status: "unavailable", items: [], nextCursor: null, message: "Market balance verification is unavailable on one or both networks." },
      };
    }

    const ownerVaultResult = await rpcAddressCall(
      fetchImpl,
      arithmosRpcUrl,
      userVaultFactory,
      selectors.vaultOf,
      account,
    );
    const registeredVault = decodeAddress(ownerVaultResult);
    if (!registeredVault) throw new Error("The UserVault factory returned an invalid owner mapping.");

    const countResult = await rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
      { to: factory, data: selectors.marketCount },
      "latest",
    ]);
    const marketCount = BigInt(countResult);
    if (marketCount > MAX_MARKET_COUNT) {
      throw new Error("The verified market count exceeds the safe indexer limit.");
    }
    if (BigInt(cursor) > marketCount) {
      return {
        statusCode: 400,
        payload: { status: "invalid", items: [], nextCursor: null, message: "The portfolio cursor is outside the market list." },
      };
    }

    const systemB = isSystemB(env);
    const end = systemB ? Number(marketCount) : marketCount < BigInt(cursor + limit) ? Number(marketCount) : cursor + limit;
    // System B reads every market's (cached) identity so it can filter and order by chain before paging.
    const indexes = systemB
      ? Array.from({ length: Number(marketCount) }, (_, offset) => offset)
      : Array.from({ length: Math.max(0, end - cursor) }, (_, offset) => cursor + offset);
    // Market list entries never change once registered, so index -> ID/token is cached.
    const indexCache = cacheFor(marketIndexCacheByFetch, fetchImpl);
    const indexKey = index => `${factory.toLowerCase()}:${index}`;
    const marketIds = await Promise.all(indexes.map(index => indexCache.get(indexKey(index))?.marketId
      ?? rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
        {
          to: factory,
          data: `${selectors.marketIdAt}${BigInt(index).toString(16).padStart(64, "0")}`,
        },
        "latest",
      ])));
    if (marketIds.some(id => !/^0x[0-9a-f]{64}$/i.test(id) || /^0x0{64}$/i.test(id))) {
      throw new Error("The market factory returned an invalid market ID.");
    }
    const tokens = await Promise.all(marketIds.map((marketId, offset) => indexCache.get(indexKey(indexes[offset]))?.token
      ?? rpcMarketIdCall(
        fetchImpl,
        arithmosRpcUrl,
        factory,
        selectors.marketTokenById,
        marketId,
      ).then(decodeAddress)));
    if (tokens.some(token => !token || /^0x0{40}$/i.test(token))) {
      throw new Error("The market factory returned a missing market-token address.");
    }
    if (indexCache.size > 5_000) indexCache.clear();
    indexes.forEach((index, offset) => indexCache.set(indexKey(index), { marketId: marketIds[offset], token: tokens[offset] }));

    if (systemB) {
      const chainFilter = Number(rawChainId) > 0 ? Number(rawChainId) : null;
      const order = (await getActiveChainVaults({ env, fetchImpl }).catch(() => ({}))).order ?? [];
      const statics = await mapConcurrent(tokens, 8, async (token, index) => {
        try {
          return { token, marketId: marketIds[index], index, ...(await readStaticMarket({ fetchImpl, env, arithmosRpcUrl, factory, marketId: marketIds[index], token })) };
        } catch {
          return null;
        }
      });
      const matching = statics
        .filter((entry) => entry && (!chainFilter || entry.sourceChainId === chainFilter)
          && marketMatches({ ...entry, marketToken: entry.token }, query))
        .sort((a, b) => chainRank(a.sourceChainId, order) - chainRank(b.sourceChainId, order) || a.index - b.index);
      const vault = /^0x0{40}$/i.test(registeredVault) ? null : registeredVault;
      const read = (entry) => readMarket({
        fetchImpl, env, robinhoodRpcUrl, arithmosRpcUrl, factory, marketId: entry.marketId, token: entry.token, owner: account, vault,
      });
      let pageEnd;
      let items;
      let total = matching.length;
      if (heldOnly) {
        // Only markets where this account holds something: a wallet or Ledger balance, or fees to claim.
        const all = await mapConcurrent(matching, 6, read);
        const held = all.filter(isHeld);
        total = held.length;
        pageEnd = Math.min(held.length, cursor + limit);
        items = held.slice(cursor, pageEnd);
      } else {
        pageEnd = Math.min(matching.length, cursor + limit);
        items = await mapConcurrent(matching.slice(cursor, pageEnd), 4, read);
      }
      const partial = items.some(item => !item.verified);
      return {
        statusCode: 200,
        payload: {
          status: items.length === 0 ? (chainFilter || query || heldOnly ? "ok" : "empty") : partial ? "partial" : "ok",
          owner: account,
          vault,
          source: "Live source-chain and Arithmos RPC reads",
          items,
          totalCount: total,
          nextCursor: pageEnd < total ? String(pageEnd) : null,
          ...(chainFilter || query ? { filtered: true } : {}),
          ...(partial ? { message: "Balances are live; some metadata could not be verified." } : {}),
        },
      };
    }
    const items = await mapConcurrent(tokens, 4, (token, index) => readMarket({
      fetchImpl,
      env,
      robinhoodRpcUrl,
      arithmosRpcUrl,
      factory,
      marketId: marketIds[index],
      token,
      owner: account,
      vault: /^0x0{40}$/i.test(registeredVault) ? null : registeredVault,
    }));
    const hasMore = BigInt(end) < marketCount;
    const partial = items.some(item => !item.verified);
    return {
      statusCode: 200,
      payload: {
        status: items.length === 0 ? "empty" : partial ? "partial" : "ok",
        owner: account,
        vault: /^0x0{40}$/i.test(registeredVault) ? null : registeredVault,
        source: isSystemB(env) ? "Live source-chain and Arithmos RPC reads" : "Live Robinhood and Arithmos RPC reads",
        items,
        nextCursor: hasMore ? String(end) : null,
        ...(partial ? { message: "Balances are live; some PonsFamily or DEX metadata could not be verified." } : {}),
      },
    };
  } catch {
    return {
      statusCode: 503,
      payload: {
        status: "unavailable",
        items: [],
        nextCursor: null,
        message: "Live market balances could not be verified. Please try again.",
      },
    };
  }
}
