// Markets kept on-chain but not shown in the app.
//
// Wrappers created by an earlier decimal-wrapper factory copied the underlying token's name
// and symbol (the first USDG wrapper was named "Global Dollar" / "USDG"), which wallets flag as
// an impersonation. Those markets only held test funds and are replaced by "Arithmos <symbol>" /
// "arithm<symbol>" wrappers, so they are hidden. Their addresses are read on-chain from each
// legacy factory's wrapperOf(underlying), so nothing here depends on a hand-computed address.
//
// ARITHMOS_LEGACY_WRAPPER_FACTORIES adds more legacy factories, and
// ARITHMOS_HIDDEN_MARKET_SOURCE_TOKENS hides specific source tokens (both comma-separated).
import { encodeAbiParameters, toFunctionSelector } from "viem";
import { listRobinhoodAllowlistedAssets } from "./robinhood-asset-allowlist.mjs";
import { rpcRequest } from "./rpc-client.mjs";

const DEFAULT_LEGACY_WRAPPER_FACTORIES = ["0xC0881Fa80bF0a378d07c54554195CBf9F2CF17Bc"];
// Underlying assets that use fewer than 18 decimals and so may have legacy wrappers.
const WRAPPED_UNDERLYING_SYMBOLS = new Set(["USDG"]);
const WRAPPER_OF = toFunctionSelector("function wrapperOf(address)");
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const ADDRESS = /^0x[0-9a-f]{40}$/;

const listOf = value => String(value ?? "").split(",").map(item => item.trim().toLowerCase()).filter(item => ADDRESS.test(item));

let legacyWrappers = new Set();
let legacyLoadedAt = 0;
let legacyLoading = null;

/// Reads the legacy wrapper addresses on-chain. Successful reads are kept; failed reads retry later.
export async function loadLegacyWrappers({ env = process.env, fetchImpl = fetch, force = false } = {}) {
  const fresh = legacyWrappers.size > 0 && Date.now() - legacyLoadedAt < 6 * 60 * 60_000;
  if (!force && (fresh || legacyLoading)) return legacyLoading ?? legacyWrappers;
  const factories = [...new Set([...DEFAULT_LEGACY_WRAPPER_FACTORIES.map(item => item.toLowerCase()), ...listOf(env.ARITHMOS_LEGACY_WRAPPER_FACTORIES)])];
  const current = String(env.ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS ?? "").toLowerCase();
  const underlyings = listRobinhoodAllowlistedAssets()
    .filter(asset => WRAPPED_UNDERLYING_SYMBOLS.has(asset.symbol))
    .map(asset => asset.address);
  const rpcUrl = env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL;
  legacyLoading = (async () => {
    const found = new Set(legacyWrappers);
    await Promise.all(factories.filter(factory => factory !== current).flatMap(factory => underlyings.map(async underlying => {
      try {
        const data = `${WRAPPER_OF}${encodeAbiParameters([{ type: "address" }], [underlying]).slice(2)}`;
        const result = await rpcRequest(fetchImpl, rpcUrl, "eth_call", [{ to: factory, data }, "latest"], { env, label: "Robinhood RPC" });
        const wrapper = typeof result === "string" && /^0x[0-9a-f]{64}$/i.test(result) ? `0x${result.slice(-40)}`.toLowerCase() : "";
        if (ADDRESS.test(wrapper) && !/^0x0{40}$/.test(wrapper)) found.add(wrapper);
      } catch {
        // Keep what is known; the next request retries.
      }
    })));
    legacyWrappers = found;
    if (found.size > 0) legacyLoadedAt = Date.now();
    legacyLoading = null;
    return found;
  })();
  return legacyLoading;
}

export function hiddenMarketSources(env = process.env) {
  return new Set([...legacyWrappers, ...listOf(env.ARITHMOS_HIDDEN_MARKET_SOURCE_TOKENS)]);
}

function isHidden(item, hidden, legacyFactories) {
  if (hidden.has(String(item?.sourceToken ?? "").toLowerCase())) return true;
  // Cached rows keep the wrapper record, which names the factory that created it.
  const factory = String(item?.wrapper?.factory ?? "").toLowerCase();
  return Boolean(factory) && legacyFactories.has(factory);
}

/// Returns the payload without hidden markets. Counts are adjusted to match.
export function withoutHiddenMarkets(payload, env = process.env) {
  if (!payload || !Array.isArray(payload.items)) return payload;
  const hidden = hiddenMarketSources(env);
  const current = String(env.ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS ?? "").toLowerCase();
  const legacyFactories = new Set([...DEFAULT_LEGACY_WRAPPER_FACTORIES.map(item => item.toLowerCase()), ...listOf(env.ARITHMOS_LEGACY_WRAPPER_FACTORIES)]
    .filter(factory => factory !== current));
  const items = payload.items.filter(item => !isHidden(item, hidden, legacyFactories));
  const removed = payload.items.length - items.length;
  if (removed === 0) return payload;
  return {
    ...payload,
    items,
    ...(Number.isInteger(payload.totalCount) ? { totalCount: Math.max(0, payload.totalCount - removed) } : {}),
  };
}
