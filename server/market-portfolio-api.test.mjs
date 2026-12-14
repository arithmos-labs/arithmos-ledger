import assert from "node:assert/strict";
import test from "node:test";
import { getMarketPortfolio } from "./market-portfolio-api.mjs";

const OWNER = "0x0000000000000000000000000000000000000002";
const VAULT = "0x0000000000000000000000000000000000000003";
const SOURCE = "0x39dBED3a2bd333467115dE45665cC57F813C4571";
const SOURCE_FACTORY = "0x0c37a24f5d23a486fa692d1500881d698b1f77a4";
const MARKET_FACTORY = "0x00000000000000000000000000000000000000fa";
const USER_VAULT_FACTORY = "0x00000000000000000000000000000000000000fb";
const SOURCE_VAULT = "0x00000000000000000000000000000000000000fc";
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

function createFetch({ hasVault = true, marketTokenAddress = MARKET_TOKEN } = {}) {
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
    if (method === "eth_chainId") return response({ result: isRobinhood ? "0x1237" : "0x76aaea" });
    if (method === "eth_blockNumber") return response({ result: "0x100" });
    if (method === "eth_getCode") return response({ result: "0x60016000" });

    const call = params?.[0];
    const selector = call?.data?.slice(0, 10)?.toLowerCase();
    if (method === "eth_getLogs") {
      return response({
        result: [{
          address: SOURCE_FACTORY,
          topics: [V1_LAUNCH_TOPIC, SOURCE_TOPIC],
        }],
      });
    }
    if (method !== "eth_call") throw new Error(`Unexpected ${method} call at ${url}.`);

    const to = call.to.toLowerCase();
    if (!isRobinhood && to === USER_VAULT_FACTORY.toLowerCase() && selector === "0x0709df45") {
      return response({ result: `0x${addressWord(hasVault ? VAULT : `0x${"0".repeat(40)}`)}` });
    }
    if (!isRobinhood && to === MARKET_FACTORY.toLowerCase()) {
      if (selector === "0xec979082") return response({ result: uintWord(1) });
      if (selector === "0x173d38f6") return response({ result: MARKET_ID });
      if (selector === "0x7b163bd9") return response({ result: MARKET_ID });
      if (selector === "0xeeda379a") {
        return response({ result: `0x${addressWord(marketTokenAddress)}` });
      }
      if (selector === "0x69b62bd3") return response({ result: MARKET_ID });
      if (selector === "0x6ddf37e5") return response({ result: uintWord(1) });
    }

    if (isRobinhood && to === SOURCE.toLowerCase()) {
      if (selector === "0x70a08231") return response({ result: uintWord(5n * 10n ** 18n) });
      if (selector === "0x06fdde03") return response({ result: abiString("Pons") });
      if (selector === "0x95d89b41") return response({ result: abiString("PONS") });
      if (selector === "0x313ce567") return response({ result: uintWord(18) });
    }
    if (isRobinhood && to === SOURCE_VAULT.toLowerCase()) {
      if (selector === "0xefabef3d") return response({ result: uintWord(3n * 10n ** 18n) });
      if (selector === "0x780148cb") return response({ result: uintWord(2n * 10n ** 18n) });
    }

    if (!isRobinhood && to === MARKET_TOKEN.toLowerCase()) {
      if (selector === "0x5f8aaa69") return response({ result: `0x${addressWord(SOURCE)}` });
      if (selector === "0x6ed71ede") return response({ result: MARKET_ID });
      if (selector === "0x1544298e") return response({ result: uintWord(4_663) });
      if (selector === "0x313ce567") return response({ result: uintWord(18) });
      if (selector === "0x06fdde03") return response({ result: abiString("Pons") });
      if (selector === "0x95d89b41") return response({ result: abiString("PONS") });
      if (selector === "0x70a08231") return response({ result: uintWord(25n * 10n ** 17n) });
    }

    throw new Error(`Unexpected eth_call ${selector} to ${to}.`);
  };
}

test("reads Robinhood EOA and Arithmos UserVault balances from verified live mappings", async () => {
  const result = await getMarketPortfolio({
    owner: OWNER,
    fetchImpl: createFetch(),
    env: {
      ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: MARKET_FACTORY,
      ARITHMOS_USER_VAULT_FACTORY_ADDRESS: USER_VAULT_FACTORY,
    },
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, "ok", JSON.stringify(result.payload.items, null, 2));
  assert.equal(result.payload.owner, OWNER);
  assert.equal(result.payload.vault, VAULT);
  assert.equal(result.payload.items.length, 1);
  assert.equal(result.payload.items[0].robinhoodBalance, (5n * 10n ** 18n).toString());
  assert.equal(result.payload.items[0].arithmosBalance, (25n * 10n ** 17n).toString());
  assert.equal(result.payload.items[0].priceUsd, 12.349);
  assert.equal(result.payload.items[0].verified, true);
});

test("reports Robinhood balances and no Arithmos balance before the UserVault exists", async () => {
  const result = await getMarketPortfolio({
    owner: OWNER,
    fetchImpl: createFetch({ hasVault: false }),
    env: {
      ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: MARKET_FACTORY,
      ARITHMOS_USER_VAULT_FACTORY_ADDRESS: USER_VAULT_FACTORY,
    },
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.vault, null);
  assert.equal(result.payload.items[0].robinhoodBalance, (5n * 10n ** 18n).toString());
  assert.equal(result.payload.items[0].arithmosBalance, null);
});

test("reads creator and backer fee claims from the Robinhood vault", async () => {
  const result = await getMarketPortfolio({
    owner: OWNER,
    fetchImpl: createFetch(),
    env: {
      ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: MARKET_FACTORY,
      ARITHMOS_USER_VAULT_FACTORY_ADDRESS: USER_VAULT_FACTORY,
      ROBINHOOD_MARKET_VAULT_ADDRESS: SOURCE_VAULT,
    },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.items[0].creatorFeesClaimable, "3000000000000000000");
  assert.equal(result.payload.items[0].backerFeesClaimable, "2000000000000000000");
});

test("does not guess market balances when production factories are missing", async () => {
  const result = await getMarketPortfolio({ owner: OWNER, fetchImpl: createFetch(), env: {} });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, "not-configured");
  assert.deepEqual(result.payload.items, []);
});

test("rejects invalid wallet addresses before making RPC requests", async () => {
  const result = await getMarketPortfolio({ owner: "0x1234", fetchImpl: createFetch() });

  assert.equal(result.statusCode, 400);
  assert.equal(result.payload.status, "invalid");
});
