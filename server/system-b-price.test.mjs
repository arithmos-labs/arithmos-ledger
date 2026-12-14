import assert from "node:assert/strict";
import test from "node:test";
import { tokenPriceUsd } from "./system-b-markets.mjs";
import { NATIVE_TOKEN } from "./system-b-chains.mjs";

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
let n = 0;
const addr = () => `0x${(++n).toString(16).padStart(40, "a")}`;

test("uses DEX Screener when it has a liquid pair", async () => {
  const token = addr();
  const calls = [];
  const quote = await tokenPriceUsd({ chainId: 8453, token, env: {}, fetchImpl: async (url) => {
    calls.push(url);
    return json([{ chainId: "base", baseToken: { address: token }, quoteToken: { address: "0x1" }, priceUsd: "2.5", priceNative: "0.001", liquidity: { usd: 1000 } }]);
  } });
  assert.deepEqual([quote.priceUsd, quote.source, calls.length], [2.5, "DEX Screener", 1]);
});

test("falls back to GeckoTerminal when DEX Screener fails", async () => {
  const token = addr();
  const quote = await tokenPriceUsd({ chainId: 4663, token, env: {}, fetchImpl: async (url) => {
    if (url.includes("dexscreener")) return json({}, 500);
    assert.match(url, /geckoterminal\.com\/api\/v2\/simple\/networks\/robinhood\/token_price\//);
    return json({ data: { attributes: { token_prices: { [token.toLowerCase()]: "17.4" } } } });
  } });
  assert.deepEqual([quote.priceUsd, quote.source], [17.4, "GeckoTerminal"]);
});

test("falls back to CoinGecko by contract when both DEX sources have nothing", async () => {
  const token = addr();
  const quote = await tokenPriceUsd({ chainId: 1, token, env: {}, fetchImpl: async (url) => {
    if (url.includes("dexscreener")) return json([]);
    if (url.includes("geckoterminal")) throw new Error("timeout");
    assert.match(url, /api\.coingecko\.com\/api\/v3\/simple\/token_price\/ethereum/);
    return json({ [token.toLowerCase()]: { usd: 0.99 } });
  } });
  assert.deepEqual([quote.priceUsd, quote.source], [0.99, "CoinGecko"]);
});

test("prices native ETH on Robinhood from CoinGecko when DEX pools are empty", async () => {
  const quote = await tokenPriceUsd({ chainId: 4663, token: NATIVE_TOKEN, nativeSymbol: "ETH", env: {}, fetchImpl: async (url) => {
    if (url.includes("simple/price?ids=ethereum")) return json({ ethereum: { usd: 3100 } });
    return json({}, 404);
  } });
  assert.deepEqual([quote.priceUsd, quote.source], [3100, "CoinGecko"]);
});

test("returns null when every provider fails", async () => {
  const quote = await tokenPriceUsd({ chainId: 56, token: addr(), env: {}, fetchImpl: async () => json({}, 503) });
  assert.equal(quote, null);
});
