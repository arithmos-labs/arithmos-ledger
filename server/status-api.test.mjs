import assert from "node:assert/strict";
import test from "node:test";
import { getPublicStatus, formatNative } from "./status-api.mjs";

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const env = {
  ARITHMOS_MARKET_RELAYER_URL: "http://relayer.internal",
  ARITHMOS_ACTIVATOR_URL: "http://activator.internal",
  ARITHMOS_RPC_URL: "http://arithmos.rpc",
  ARITHMOS_MARKET_GATEWAY_ADDRESS: "0x6d5058b6E4AA2Ba214dC75a003250F70d4EDe482",
};
const now = Math.floor(Date.now() / 1000);
const relayerHealth = {
  status: "ok", relayerAddress: "0xc85B7aC8E7699ec03D9915f09381C593871C1D1f", error: null, lastCycleAt: new Date().toISOString(),
  attestors: [{ index: 1, ok: true, address: "0x1" }, { index: 2, ok: true, address: "0x2" }, { index: 3, ok: false, address: null }],
  lanes: { 1: { nextBlock: 1002, latestBlock: 1012, confirmations: 12, queued: 0, balance: "5000000000000000", error: null, failingSince: null } },
  userActionsEnabled: true, marketDepositsEnabled: true, marketRegistrationEnabled: true, queuedDestinationEvents: 0,
};
async function fetchImpl(url, init = {}) {
  const href = String(url);
  if (href === "http://relayer.internal/healthz") return json(relayerHealth);
  if (href === "http://activator.internal/healthz") return json({ status: "ok", activator: "0x6969E9E0CAFb2f3771bBefC43ACdeC3CD960A7B0" });
  if (href.startsWith("http://activator.internal/activation/status")) return json({ jobs: [] });
  const body = JSON.parse(init.body ?? "{}");
  const reply = (result) => json({ jsonrpc: "2.0", id: body.id, result });
  if (href === "http://arithmos.rpc") {
    if (body.method === "eth_getBlockByNumber") return reply({ number: "0x64", timestamp: `0x${now.toString(16)}` });
    if (body.method === "eth_getBalance") return reply("0xde0b6b3a7640000");
    if (body.method === "eth_call") {
      // gateway: getSourceChainIds -> [1]; sourceVaultByChain -> vault
      if (body.params[0].data.startsWith("0x")) {
        const data = body.params[0].data;
        if (data.length <= 10) return reply("0x" + "20".padStart(64, "0") + "1".padStart(64, "0") + "1".padStart(64, "0"));
        return reply("0x" + "ec77b401d07a95632becb2842dd7e82fe90bbdd1".padStart(64, "0"));
      }
    }
  }
  // Source chain RPCs.
  if (body.method === "eth_blockNumber") return reply("0x3f4");
  if (body.method === "eth_getBlockByNumber") return reply({ timestamp: `0x${(body.params[0] === "0x3f4" ? now : now - 600).toString(16)}` });
  if (body.method === "eth_gasPrice") return reply("0x3b9aca00");
  if (body.method === "eth_getBalance") return reply("0x11c37937e08000");
  return reply("0x");
}

test("public status reports services and chains without wallet data", async () => {
  const { payload } = await getPublicStatus({ env, fetchImpl });
  assert.equal(payload.components.find((item) => item.key === "attestors").status, "degraded");
  assert.match(payload.components.find((item) => item.key === "attestors").detail, /2 of 3 online/);
  const ethereum = payload.chains.find((item) => item.chainId === 1);
  assert.ok(ethereum, JSON.stringify(payload.chains));
  assert.equal(ethereum.blocksBehind, 0);
  assert.match(ethereum.shieldEstimate, /min/);
  const text = JSON.stringify(payload);
  assert.doesNotMatch(text, /c85B7aC8|balance|6969E9E0/i, "no wallet addresses or balances in the public payload");
});

test("native amounts are formatted compactly", () => {
  assert.equal(formatNative("5000000000000000"), "0.005");
  assert.equal(formatNative("1"), "<0.000001");
  assert.equal(formatNative("1000000000000000000"), "1");
});
