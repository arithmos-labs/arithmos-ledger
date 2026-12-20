import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { encodeAbiParameters, keccak256, parseAbi, toBytes, toFunctionSelector, decodeFunctionData } from "viem";
import {
  getChainsOverview,
  getMarketCandidate,
  hashOpenListing,
  hashRobinhoodAllowlistListing,
  lookupTokenAcrossChains,
  OPEN_LISTING_VERSION,
  NATIVE_LISTING_VERSION,
} from "./system-b-api.mjs";

const GATEWAY = "0x00000000000000000000000000000000000000aa";
const ETH_VAULT = "0x000000000000000000000000000000000000e701";
const RH_VAULT = "0x0000000000000000000000000000000000004663";
const TOKEN = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";
const enc = (type, value) => encodeAbiParameters([{ type }], [value]);
const id = (text) => keccak256(toBytes(text));
const gwAbi = parseAbi(["function sourceVaultByChain(uint256) view returns (address)"]);
const SEL = {
  ids: toFunctionSelector("getSourceChainIds()"),
  vault: toFunctionSelector("sourceVaultByChain(uint256)"),
  market: toFunctionSelector("marketIdByToken(address)"),
  name: toFunctionSelector("name()"),
  symbol: toFunctionSelector("symbol()"),
  decimals: toFunctionSelector("decimals()"),
};

function fakeChains({ tokenOn = ["ethereum-rpc.publicnode.com"], registered = false } = {}) {
  return async (url, init) => {
    const { method, params, id: rpcId } = JSON.parse(init.body);
    const reply = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: rpcId, result }), text: async () => "" });
    const host = new URL(url).host;
    if (method === "eth_getCode") return reply(tokenOn.includes(host) ? "0x6080" : "0x");
    const { to, data } = params[0];
    const selector = data.slice(0, 10);
    if (to.toLowerCase() === GATEWAY.toLowerCase()) {
      if (selector === SEL.ids) return reply(enc("uint256[]", [1n, 4663n]));
      const { args: [chain] } = decodeFunctionData({ abi: gwAbi, data });
      return reply(enc("address", chain === 1n ? ETH_VAULT : RH_VAULT));
    }
    if (selector === SEL.market) return reply(enc("bytes32", registered ? id("m") : `0x${"0".repeat(64)}`));
    if (selector === SEL.name) return reply(enc("string", "Pepe"));
    if (selector === SEL.symbol) return reply(enc("string", "PEPE"));
    if (selector === SEL.decimals) return reply(enc("uint8", 18));
    throw new Error(`unexpected call ${selector}`);
  };
}
const env = { ARITHMOS_MARKET_GATEWAY_ADDRESS: GATEWAY, ARITHMOS_RPC_URL: "https://rpc.arithmos.fun" };

test("chains overview reads active chains from the hub and lists the rest as available", async () => {
  const { payload } = await getChainsOverview({ env: { ...env, ARITHMOS_MARKET_GATEWAY_ADDRESS: "0x00000000000000000000000000000000000000ab" }, fetchImpl: async (url, init) => {
    const { params, id: rpcId } = JSON.parse(init.body);
    const data = params[0].data;
    const result = data.startsWith(SEL.ids) ? enc("uint256[]", [1n, 4663n]) : enc("address", ETH_VAULT);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: rpcId, result }) };
  } });
  assert.deepEqual(payload.active.map((chain) => chain.key), ["robinhood", "ethereum"]);
  assert.equal(payload.available.length, 17);
  assert.equal(payload.moreComingSoon, true);
  assert.ok(!JSON.stringify(payload).includes("zkSync"));
});

test("token lookup finds the chains that have code at the address", async () => {
  const { payload } = await lookupTokenAcrossChains(TOKEN, { env, fetchImpl: fakeChains({ tokenOn: ["ethereum-rpc.publicnode.com", "mainnet.base.org"] }) });
  assert.equal(payload.status, "found");
  const byKey = Object.fromEntries(payload.matches.map((match) => [match.chainId, match]));
  assert.equal(byKey[1].active, true);
  assert.equal(byKey[1].label.text, "Official PEPE");
  assert.equal(byKey[8453].active, false);
  assert.equal(byKey[8453].activatable, true);
});

test("chains are ordered Robinhood, Ethereum, then activation order; search matches symbol, name and addresses", async () => {
  const { chainRank, marketMatches } = await import("./system-b-api.mjs");
  const order = [1, 4663, 8453, 56];
  const sorted = [56, 1, 8453, 4663].sort((a, b) => chainRank(a, order) - chainRank(b, order));
  assert.deepEqual(sorted, [4663, 1, 8453, 56]);
  const item = { symbol: "USDG", name: "Global Dollar", sourceToken: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", marketToken: "0xabc0000000000000000000000000000000000def" };
  assert.ok(marketMatches(item, "usdg"));
  assert.ok(marketMatches(item, "global"));
  assert.ok(marketMatches(item, "0x5FC536"));
  assert.ok(marketMatches(item, "000def"));
  assert.ok(!marketMatches(item, "pepe"));
  assert.ok(marketMatches(item, ""));
});

test("Robinhood tokens get Robinhood stock / PonsFamily labels; official labels win", async () => {
  const { marketLabelFor } = await import("./system-b-markets.mjs");
  const { listRobinhoodAllowlistedAssets } = await import("./robinhood-asset-allowlist.mjs");
  const stock = listRobinhoodAllowlistedAssets().find((asset) => asset.kind === "robinhood-stock");
  assert.deepEqual(marketLabelFor(4663, stock.address), { label: "stock", text: "Robinhood stock" });
  assert.deepEqual(marketLabelFor(4663, "0xaa07a0e9209e16ac99708c3ec70159c6ef3128a3", { ponsVersion: 2 }), { label: "launchpad", text: "PonsFamily · V2" });
  assert.equal(marketLabelFor(4663, "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168").text, "Official USDG");
  assert.equal(marketLabelFor(1, stock.address), null);
});

test("arithmosMarketFor reports waiting, then the created market token and its creation transaction", async () => {
  const { arithmosMarketFor } = await import("./system-b-api.mjs");
  const factory = "0x1568A6b89559f6a6D761Fa4ebf8a26cccb218773";
  const marketId = `0x${"ab".repeat(32)}`;
  let token = "0x0000000000000000000000000000000000000000";
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    let result;
    if (body.method === "eth_call") {
      result = body.params[0].data.startsWith(toFunctionSelector("marketIdForSource(uint256,address)"))
        ? encodeAbiParameters([{ type: "bytes32" }], [marketId])
        : encodeAbiParameters([{ type: "address" }], [token]);
    } else if (body.method === "eth_getLogs") {
      assert.equal(body.params[0].topics[1], marketId);
      result = [{ transactionHash: `0x${"cd".repeat(32)}` }];
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const env = { ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: factory, ARITHMOS_RPC_URL: "https://rpc.test" };
  const tokenAddress = "0x39dBED3a2bd333467115dE45665cC57F813C4571";
  assert.deepEqual(await arithmosMarketFor(4663, tokenAddress, { env, fetchImpl }), { status: "waiting", marketId });
  token = "0x1111111111111111111111111111111111111111";
  const created = await arithmosMarketFor(4663, tokenAddress, { env, fetchImpl });
  assert.equal(created.status, "created");
  assert.equal(created.marketToken, token);
  assert.equal(created.transactionHash, `0x${"cd".repeat(32)}`);
  assert.deepEqual(await arithmosMarketFor(4663, tokenAddress, { env: {}, fetchImpl }), { status: "unknown" });
});

test("isHeld keeps only markets with a balance or fees, and keeps unreadable wallet balances", async () => {
  const { isHeld } = await import("./market-portfolio-api.mjs");
  const base = { sourceBalance: "0", robinhoodBalance: "0", arithmosBalance: "0", creatorFeesClaimable: "0", backerFeesClaimable: "0" };
  assert.equal(isHeld(base), false);
  assert.equal(isHeld({ ...base, sourceBalance: "5", robinhoodBalance: "5" }), true);
  assert.equal(isHeld({ ...base, arithmosBalance: "1" }), true);
  assert.equal(isHeld({ ...base, creatorFeesClaimable: "2" }), true);
  assert.equal(isHeld({ ...base, sourceBalance: null }), true);
});

