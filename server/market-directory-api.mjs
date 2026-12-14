import { lookupPonsMarket } from "./market-api.mjs";
import { rpcRequest } from "./rpc-client.mjs";
import { describeSystemBMarket, isSystemB, sourceRpc, validSystemBMetadata } from "./system-b-markets.mjs";
import { chainRank, getActiveChainVaults, marketMatches } from "./system-b-api.mjs";

const ARITHMOS_CHAIN_ID = "0x76aaea";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const MAX_PAGE_SIZE = 10;
const MAX_MARKET_COUNT = 10_000n;
const selectors = {
  marketCount: "0xec979082",
  marketIdAt: "0x173d38f6",
  marketTokenById: "0xeeda379a",
  marketIdByToken: "0x69b62bd3",
  isMarketToken: "0x6ddf37e5",
  sourceToken: "0x5f8aaa69",
  marketId: "0x6ed71ede",
  sourceChainId: "0x1544298e",
  decimals: "0x313ce567",
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  totalBackingShares: "0xf6a04bca",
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

function pageNumber(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (!/^\d+$/.test(String(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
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

async function readMarket({ fetchImpl, env, rpcUrl, factory, marketId, token, totalBacking }) {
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
    rpc(fetchImpl, rpcUrl, "eth_getCode", [token, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.sourceToken }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.marketId }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.sourceChainId }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.decimals }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.name }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.symbol }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{
      to: factory,
      data: `${selectors.marketIdByToken}${addressWord(token)}`,
    }, "latest"]),
    rpc(fetchImpl, rpcUrl, "eth_call", [{
      to: factory,
      data: `${selectors.isMarketToken}${addressWord(token)}`,
    }, "latest"]),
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
  const systemB = isSystemB(env);
  if (
    !sourceToken
      || /^0x0{40}$/i.test(sourceToken)
      || tokenMarketId.toLowerCase() !== marketId.toLowerCase()
      || factoryMarketId.toLowerCase() !== marketId.toLowerCase()
      || BigInt(factoryIsMarket) !== 1n
      || (systemB ? !validSystemBMetadata({ sourceChainId, decimals }) : sourceChainId !== 4_663n || decimals !== 18)
      || !name
      || !symbol
      || !/^0x[0-9a-f]+$/i.test(tokenCode)
      || /^0x0*$/i.test(tokenCode)
  ) throw new Error("The market factory returned an inconsistent token mapping.");

  if (systemB) {
    const described = await describeSystemBMarket({ fetchImpl, env, sourceChainId, sourceToken, marketId, symbol });
    return {
      marketId,
      sourceToken,
      marketToken: token,
      name,
      symbol,
      arithmosSymbol: symbol,
      decimals,
      totalBacking: totalBacking.toString(),
      ...described,
    };
  }

  const lookup = await lookupPonsMarket(sourceToken, { fetchImpl, env });
  const candidate = lookup.payload.status === "eligible" ? lookup.payload.candidate : null;
  const verified = Boolean(
    candidate
      && candidate.marketFactoryStatus === "market-exists"
      && candidate.marketTokenAddress?.toLowerCase() === token.toLowerCase(),
  );
  const verificationReason = verified
    ? null
    : candidate?.marketFactoryStatus === "market-mismatch"
      ? "The source listing and Arithmos factory mappings do not match."
      : lookup.payload.status === "unsupported" || lookup.payload.status === "unavailable"
        ? lookup.payload.message
        : lookup.payload.status === "not-listed"
          ? "This source token is no longer present in the PonsFamily listing."
          : candidate
            ? `The Arithmos market mapping is ${candidate.marketFactoryStatus}.`
            : "Source verification is temporarily unavailable.";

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
    priceUsd: verified ? candidate.priceUsd : null,
    priceSource: verified ? candidate.priceSource : null,
    imageUrl: verified ? candidate.imageUrl : null,
    listingUrl: verified ? candidate.listingUrl : null,
    sourceKind: candidate?.sourceKind ?? null,
    sourceLabel: candidate?.sourceLabel ?? null,
    wrapper: verified ? candidate.wrapper ?? null : null,
    totalBacking: totalBacking.toString(),
    verified,
    verificationReason,
  };
}

// System B index: each market's chain, token and searchable metadata (immutable, so cached)
// plus its live total backing from its own source-chain vault.
const systemBMetaByMarket = new Map();
async function systemBIndex({ fetchImpl, env, rpcUrl, factory, marketIds }) {
  const vaults = await getActiveChainVaults({ env, fetchImpl });
  return mapConcurrent(marketIds, 8, async (marketId, index) => {
    let meta = systemBMetaByMarket.get(marketId);
    if (!meta) {
      try {
        const token = decodeAddress(await rpc(fetchImpl, rpcUrl, "eth_call", [{ to: factory, data: `${selectors.marketTokenById}${marketId.slice(2)}` }, "latest"]));
        const [chainResult, sourceResult, nameResult, symbolResult] = await Promise.all([
          rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.sourceChainId }, "latest"]),
          rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.sourceToken }, "latest"]),
          rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.name }, "latest"]),
          rpc(fetchImpl, rpcUrl, "eth_call", [{ to: token, data: selectors.symbol }, "latest"]),
        ]);
        meta = { token, chainId: Number(BigInt(chainResult)), sourceToken: decodeAddress(sourceResult), name: decodeString(nameResult), symbol: decodeString(symbolResult) };
        if (systemBMetaByMarket.size > 20_000) systemBMetaByMarket.clear();
        systemBMetaByMarket.set(marketId, meta);
      } catch {
        return { marketId, index, totalBacking: 0n, chainId: 0, marketToken: null };
      }
    }
    let totalBacking = 0n;
    const vault = vaults[meta.chainId];
    if (vault) {
      try {
        totalBacking = BigInt(await sourceRpc(fetchImpl, env, meta.chainId, "eth_call", [{ to: vault, data: `${selectors.totalBackingShares}${marketId.slice(2)}` }, "latest"]));
      } catch {
        totalBacking = 0n;
      }
    }
    return { marketId, index, totalBacking, chainId: meta.chainId, marketToken: meta.token, sourceToken: meta.sourceToken, name: meta.name, symbol: meta.symbol, order: vaults.order ?? [] };
  });
}

export async function getMarketDirectory({
  cursor: rawCursor,
  limit: rawLimit,
  maxLimit = MAX_PAGE_SIZE,
  chainId: rawChainId = null,
  query = "",
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  const factory = env.ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS || "";
  if (!ADDRESS_PATTERN.test(factory) || /^0x0{40}$/i.test(factory)) {
    return {
      statusCode: 200,
      payload: {
        status: "not-configured",
        items: [],
        nextCursor: null,
        message: "The Arithmos market factory is not configured yet.",
      },
    };
  }
  const cursor = pageNumber(rawCursor, 0);
  const limit = pageNumber(rawLimit, MAX_PAGE_SIZE);
  if (cursor === null || limit === null || limit < 1 || limit > maxLimit) {
    return { statusCode: 400, payload: { status: "invalid", items: [], nextCursor: null } };
  }

  const rpcUrl = env.ARITHMOS_RPC_URL ?? DEFAULT_ARITHMOS_RPC_URL;
  try {
    const [chainId, factoryCode] = await Promise.all([
      rpc(fetchImpl, rpcUrl, "eth_chainId", []),
      rpc(fetchImpl, rpcUrl, "eth_getCode", [factory, "latest"]),
    ]);
    if (chainId.toLowerCase() !== ARITHMOS_CHAIN_ID || /^0x0*$/i.test(factoryCode)) {
      return {
        statusCode: 503,
        payload: { status: "unavailable", items: [], nextCursor: null, message: "The Arithmos market factory could not be verified on mainnet." },
      };
    }
    const countResult = await rpc(fetchImpl, rpcUrl, "eth_call", [
      { to: factory, data: selectors.marketCount },
      "latest",
    ]);
    const marketCount = BigInt(countResult);
    if (marketCount > MAX_MARKET_COUNT) throw new Error("The market count exceeds the safe indexer limit.");
    if (BigInt(cursor) > marketCount) {
      return { statusCode: 400, payload: { status: "invalid", items: [], nextCursor: null } };
    }
    const totalCount = Number(marketCount);
    const allIndexes = Array.from({ length: totalCount }, (_, index) => index);
    const allMarketIds = await mapConcurrent(allIndexes, 8, index => rpc(fetchImpl, rpcUrl, "eth_call", [
      {
        to: factory,
        data: `${selectors.marketIdAt}${BigInt(index).toString(16).padStart(64, "0")}`,
      },
      "latest",
    ]));
    if (allMarketIds.some(id => !/^0x[0-9a-f]{64}$/i.test(id) || /^0x0{64}$/i.test(id))) {
      throw new Error("The factory returned an invalid market ID.");
    }
    const sourceVault = env.ROBINHOOD_MARKET_VAULT_ADDRESS || "";
    const robinhoodRpcUrl = env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL;
    const hasSourceVault = ADDRESS_PATTERN.test(sourceVault) && !/^0x0{40}$/i.test(sourceVault);
    if (isSystemB(env)) {
      // System B: filter by chain / search, then order Robinhood, Ethereum, other chains, and by
      // backing within a chain, before paging.
      const chainFilter = Number(rawChainId) > 0 ? Number(rawChainId) : null;
      const index = await systemBIndex({ fetchImpl, env, rpcUrl, factory, marketIds: allMarketIds });
      const filtered = index
        .filter((entry) => entry.marketToken && (!chainFilter || entry.chainId === chainFilter) && marketMatches(entry, query))
        .sort((a, b) => chainRank(a.chainId, a.order) - chainRank(b.chainId, b.order)
          || (b.totalBacking > a.totalBacking ? 1 : b.totalBacking < a.totalBacking ? -1 : a.index - b.index));
      const matchCount = filtered.length;
      if (cursor > matchCount) return { statusCode: 400, payload: { status: "invalid", items: [], nextCursor: null } };
      const pageEnd = Math.min(matchCount, cursor + limit);
      const page = filtered.slice(cursor, pageEnd);
      const items = await mapConcurrent(page, 4, (entry) => readMarket({
        fetchImpl, env, rpcUrl, factory, marketId: entry.marketId, token: entry.marketToken, totalBacking: entry.totalBacking,
      }));
      const partial = items.some(item => !item.verified);
      const isFiltered = Boolean(chainFilter || String(query || "").trim());
      return {
        statusCode: 200,
        payload: {
          status: items.length === 0 ? (isFiltered ? "ok" : "empty") : partial ? "partial" : "ok",
          items,
          totalCount: matchCount,
          page: Math.floor(cursor / limit) + 1,
          pageSize: limit,
          totalPages: Math.max(1, Math.ceil(matchCount / limit)),
          nextCursor: pageEnd < matchCount ? String(pageEnd) : null,
          ...(isFiltered ? { filtered: true } : {}),
          ...(partial ? { message: "Only verified listings include price and logo data; some market checks need attention." } : {}),
        },
      };
    }
    const backingByIndex = hasSourceVault
      ? await mapConcurrent(allMarketIds, 8, async marketId => {
          try {
            const raw = await rpc(fetchImpl, robinhoodRpcUrl, "eth_call", [
              { to: sourceVault, data: `${selectors.totalBackingShares}${marketId.slice(2)}` },
              "latest",
            ]);
            return BigInt(raw);
          } catch {
            return 0n;
          }
        })
      : allMarketIds.map(() => 0n);

    const ranked = allMarketIds
      .map((marketId, index) => ({ marketId, index, totalBacking: backingByIndex[index] ?? 0n }))
      .sort((a, b) => (b.totalBacking > a.totalBacking ? 1 : b.totalBacking < a.totalBacking ? -1 : a.index - b.index));

    const end = Math.min(totalCount, cursor + limit);
    const pageEntries = ranked.slice(cursor, end);
    const tokens = await Promise.all(pageEntries.map(entry => rpc(fetchImpl, rpcUrl, "eth_call", [
      { to: factory, data: `${selectors.marketTokenById}${entry.marketId.slice(2)}` },
      "latest",
    ]).then(decodeAddress)));
    if (tokens.some(token => !token || /^0x0{40}$/i.test(token))) {
      throw new Error("The factory returned a missing market token.");
    }
    const items = await mapConcurrent(tokens, 4, (token, index) => readMarket({
      fetchImpl,
      env,
      rpcUrl,
      factory,
      marketId: pageEntries[index].marketId,
      token,
      totalBacking: pageEntries[index].totalBacking,
    }));
    const partial = items.some(item => !item.verified);
    const hasMore = end < totalCount;
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const page = Math.floor(cursor / limit) + 1;
    return {
      statusCode: 200,
      payload: {
        status: items.length === 0 ? "empty" : partial ? "partial" : "ok",
        items,
        totalCount,
        page,
        pageSize: limit,
        totalPages,
        nextCursor: hasMore ? String(end) : null,
        ...(partial ? { message: "Only verified listings include price and logo data; some market checks need attention." } : {}),
      },
    };
  } catch {
    return {
      statusCode: 503,
      payload: {
        status: "unavailable",
        items: [],
        nextCursor: null,
        message: "The live Arithmos market directory could not be verified. Please try again.",
      },
    };
  }
}
