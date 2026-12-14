import assert from "node:assert/strict";
import test from "node:test";
import { getMarketDirectory } from "./market-directory-api.mjs";

const SOURCE = "0x39dBED3a2bd333467115dE45665cC57F813C4571";
const SOURCE_FACTORY = "0x0c37a24f5d23a486fa692d1500881d698b1f77a4";
const MARKET_FACTORY = "0x00000000000000000000000000000000000000fa";
const MARKET_TOKEN = "0x00000000000000000000000000000000000000bb";
const MARKET_ID = `0x${"11".repeat(32)}`;
const SOURCE_TOPIC = `0x${SOURCE.slice(2).toLowerCase().padStart(64, "0")}`;
const V1_LAUNCH_TOPIC = "0xdb51ea9ad51ab453a65a4cb7e60c3cb378c9501bb002609f8f97778fb6c4235a";

function addressWord(value) {
  return value.slice(2).toLowerCase().padStart(64, "0");
}

function uintWord(value) {
  return `0x${BigInt(value).toString(16).padStart(64, "0")}`;
}

function abiString(value) {
  const bytes = Buffer.from(value, "utf8");
  const length = BigInt(bytes.length).toString(16).padStart(64, "0");
  const padded = bytes.toString("hex").padEnd(Math.ceil(bytes.length / 32) * 64, "0");
  return `0x${(32n).toString(16).padStart(64, "0")}${length}${padded}`;
}

function response(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function createFetch({ arithmosChainId = "0x76aaea" } = {}) {
  return async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith("https://ponsfamily.com/api/launches?")) {
      return response({
        items: [{
          address: SOURCE,
          name: "Pons",
          symbol: "PONS",
          protocol: "v1",
          factory: SOURCE_FACTORY,
          launchedBlock: 10,
          decimals: 18,
          artwork: "ipfs://bafybeiehcgbqotmir6tqi76eorpihucphlry53cx3mmnxgmqjjxpwherwq",
        }],
      });
    }
    if (url.startsWith("https://api.dexscreener.com/token-pairs/v1/robinhood/")) {
      return response([{
        chainId: "robinhood",
        pairAddress: "0x00000000000000000000000000000000000000cc",
        baseToken: { address: SOURCE, name: "Pons", symbol: "PONS" },
        quoteToken: { address: "0x0000000000000000000000000000000000000001", name: "Wrapped Ether", symbol: "WETH" },
        priceUsd: "12.349",
        liquidity: { usd: 100_000 },
        info: { imageUrl: "https://cdn.dexscreener.com/token-image/example" },
      }]);
    }
    const isRobinhood = url === "https://rpc.mainnet.chain.robinhood.com";
    const request = JSON.parse(options.body);
    const { method, params } = request;
    if (method === "eth_chainId") return response({ result: isRobinhood ? "0x1237" : arithmosChainId });
    if (method === "eth_blockNumber") return response({ result: "0x100" });
    if (method === "eth_getCode") return response({ result: "0x60016000" });
    if (method === "eth_getLogs") {
      return response({ result: [{ address: SOURCE_FACTORY, topics: [V1_LAUNCH_TOPIC, SOURCE_TOPIC] }] });
    }
    if (method !== "eth_call") throw new Error(`Unexpected ${method} call.`);

    const call = params?.[0];
    const to = call?.to?.toLowerCase();
    const selector = call?.data?.slice(0, 10)?.toLowerCase();
    if (!isRobinhood && to === MARKET_FACTORY.toLowerCase()) {
      if (selector === "0xec979082") return response({ result: uintWord(1) });
      if (selector === "0x173d38f6") return response({ result: MARKET_ID });
      if (selector === "0x7b163bd9") return response({ result: MARKET_ID });
      if (selector === "0xeeda379a") return response({ result: `0x${addressWord(MARKET_TOKEN)}` });
      if (selector === "0x69b62bd3") return response({ result: MARKET_ID });
      if (selector === "0x6ddf37e5") return response({ result: uintWord(1) });
    }
    if (isRobinhood && to === SOURCE.toLowerCase()) {
      if (selector === "0x06fdde03") return response({ result: abiString("Pons") });
      if (selector === "0x95d89b41") return response({ result: abiString("PONS") });
      if (selector === "0x313ce567") return response({ result: uintWord(18) });
    }
    if (!isRobinhood && to === MARKET_TOKEN.toLowerCase()) {
      if (selector === "0x5f8aaa69") return response({ result: `0x${addressWord(SOURCE)}` });
      if (selector === "0x6ed71ede") return response({ result: MARKET_ID });
      if (selector === "0x1544298e") return response({ result: uintWord(4_663) });
      if (selector === "0x313ce567") return response({ result: uintWord(18) });
      if (selector === "0x06fdde03") return response({ result: abiString("Pons") });
      if (selector === "0x95d89b41") return response({ result: abiString("PONS") });
    }
    throw new Error(`Unexpected eth_call ${selector} to ${to}.`);
  };
}

test("lists only exact on-chain markets verified against PonsFamily and DEX Screener", async () => {
  const result = await getMarketDirectory({
    fetchImpl: createFetch(),
    env: { ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: MARKET_FACTORY },
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, "ok");
  assert.equal(result.payload.items.length, 1);
  assert.equal(result.payload.items[0].sourceToken.toLowerCase(), SOURCE.toLowerCase());
  assert.equal(result.payload.items[0].marketToken, MARKET_TOKEN);
  assert.equal(result.payload.items[0].priceUsd, 12.349);
  assert.equal(result.payload.items[0].verified, true);
});

test("does not invent a market directory before the factory is configured", async () => {
  const result = await getMarketDirectory({ fetchImpl: createFetch(), env: {} });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, "not-configured");
  assert.deepEqual(result.payload.items, []);
});

test("rejects an Arithmos RPC on the wrong chain", async () => {
  const result = await getMarketDirectory({
    fetchImpl: createFetch({ arithmosChainId: "0x1" }),
    env: { ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: MARKET_FACTORY },
  });

  assert.equal(result.statusCode, 503);
  assert.equal(result.payload.status, "unavailable");
  assert.deepEqual(result.payload.items, []);
});
