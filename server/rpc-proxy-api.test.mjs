import assert from "node:assert/strict";
import test from "node:test";
import { proxyArithmosRpc } from "./rpc-proxy-api.mjs";
import { rpcRequest, RPC_ACCESS_KEY_HEADER } from "./rpc-client.mjs";

const KEY = "k".repeat(40);
const ENV = { ARITHMOS_RPC_URL: "https://rpc.arithmos.fun", ARITHMOS_RPC_ACCESS_KEY: KEY };

test("the browser proxy forwards read calls with the access key", async () => {
  let seen;
  const fetchImpl = async (url, options) => {
    seen = { url, headers: options.headers };
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x1" }) };
  };
  const result = await proxyArithmosRpc({
    body: { jsonrpc: "2.0", id: 1, method: "eth_call", params: [] }, env: ENV, fetchImpl, remoteAddress: "10.0.0.1",
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.result, "0x1");
  assert.equal(seen.url, "https://rpc.arithmos.fun");
  assert.equal(seen.headers[RPC_ACCESS_KEY_HEADER], KEY);
});

test("the browser proxy refuses write methods", async () => {
  const result = await proxyArithmosRpc({
    body: { jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: ["0x00"] }, env: ENV,
    fetchImpl: async () => { throw new Error("must not be called"); }, remoteAddress: "10.0.0.2",
  });
  assert.equal(result.statusCode, 403);
});

test("server RPC calls retry a temporary 520 and never send the key to Robinhood", async () => {
  const seen = [];
  let calls = 0;
  const fetchImpl = async (url, options) => {
    seen.push(options.headers[RPC_ACCESS_KEY_HEADER]);
    calls += 1;
    if (calls === 1) return { ok: false, status: 520, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x1237" }) };
  };
  const result = await rpcRequest(fetchImpl, "https://rpc.mainnet.chain.robinhood.com", "eth_chainId", [], { env: ENV });
  assert.equal(result, "0x1237");
  assert.equal(calls, 2);
  assert.deepEqual(seen, [undefined, undefined]);
});

test("the Robinhood read proxy uses the public Robinhood RPC, never sends the key, and reuses fresh reads", async () => {
  const { proxyRobinhoodRpc } = await import("./rpc-proxy-api.mjs");
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, key: options.headers[RPC_ACCESS_KEY_HEADER] });
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 7, result: "0x2a" }) };
  };
  const body = { jsonrpc: "2.0", id: 7, method: "eth_getBalance", params: ["0x00000000000000000000000000000000000000cc", "latest"] };
  const first = await proxyRobinhoodRpc({ body, env: ENV, fetchImpl, remoteAddress: "10.0.0.3" });
  const second = await proxyRobinhoodRpc({ body: { ...body, id: 8 }, env: ENV, fetchImpl, remoteAddress: "10.0.0.3" });
  assert.equal(first.payload.result, "0x2a");
  assert.equal(second.payload.result, "0x2a");
  assert.equal(second.payload.id, 8);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://rpc.mainnet.chain.robinhood.com");
  assert.equal(seen[0].key, undefined);
});

test("markets from the legacy wrapper factory are hidden, using the on-chain wrapper address", async () => {
  const { loadLegacyWrappers, withoutHiddenMarkets } = await import("./hidden-markets.mjs");
  const legacyWrapper = "0x00000000000000000000000000000000000000c1";
  const env = { ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS: "0x23e819726a39f6363747674fc470CDF5Fd77983E" };
  let asked = "";
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    asked = body.params[0].to;
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: `0x${legacyWrapper.slice(2).padStart(64, "0")}` }) };
  };
  await loadLegacyWrappers({ env, fetchImpl, force: true });
  assert.equal(asked.toLowerCase(), "0xc0881fa80bf0a378d07c54554195cbf9f2cf17bc");
  const payload = {
    items: [
      { sourceToken: legacyWrapper },
      { sourceToken: "0x00000000000000000000000000000000000000c2", wrapper: { factory: "0xC0881Fa80bF0a378d07c54554195CBf9F2CF17Bc" } },
      { sourceToken: "0x00000000000000000000000000000000000000c3", wrapper: { factory: env.ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS } },
      { sourceToken: "0x00000000000000000000000000000000000000aa" },
    ],
    totalCount: 4,
  };
  const result = withoutHiddenMarkets(payload, env);
  assert.deepEqual(result.items.map(item => item.sourceToken), ["0x00000000000000000000000000000000000000c3", "0x00000000000000000000000000000000000000aa"]);
  assert.equal(result.totalCount, 2);
});
