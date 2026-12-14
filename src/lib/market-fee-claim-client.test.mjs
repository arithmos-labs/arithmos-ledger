import assert from "node:assert/strict";
import test from "node:test";
import { claimMarketFees } from "./market-fee-claim-client.mjs";

const ACCOUNT = "0x0000000000000000000000000000000000000044";
const SOURCE_VAULT = "0x0000000000000000000000000000000000000055";
const MARKET_ID = `0x${"c3".repeat(32)}`;
const TX_HASH = `0x${"a1".repeat(32)}`;
const CLAIM_ID = `0x${"b2".repeat(32)}`;
const EVENT = "0x56bcbfb310e9fc84d8e528194f9ecc6f48c25b0dde1b1c9783c811d2d2039c8a";
const OWNER_TOPIC = `0x${ACCOUNT.slice(2).toLowerCase().padStart(64, "0")}`;

function createProvider({ selector = "0x9bcf9a03", matchingEvent = true } = {}) {
  const calls = [];
  return {
    calls,
    async request({ method, params }) {
      calls.push({ method, params });
      if (method === "eth_chainId") return "0x1237";
      if (method === "eth_accounts") return [ACCOUNT];
      if (method === "eth_sendTransaction") return TX_HASH;
      if (method === "eth_getTransactionReceipt") return {
        status: "0x1",
        blockNumber: "0x44",
        logs: [{
          address: SOURCE_VAULT,
          topics: [
            matchingEvent ? EVENT : `0x${"00".repeat(32)}`,
            CLAIM_ID,
            MARKET_ID,
            OWNER_TOPIC,
          ],
        }],
      };
      if (method === "eth_call") return "0x";
      if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
      if (method === "eth_sendTransaction" && params?.[0]?.data?.startsWith(selector)) return TX_HASH;
      throw new Error(`Unexpected wallet method: ${method}`);
    },
  };
}

test("creator fee claim signs the correct Robinhood call and checks its exact event", async () => {
  const provider = createProvider();
  const result = await claimMarketFees({
    provider,
    account: ACCOUNT,
    sourceVault: SOURCE_VAULT,
    marketId: MARKET_ID,
    amount: "1230000000000000000",
    kind: "creator",
  });
  assert.equal(result.status, "confirmed");
  assert.equal(result.claimId, CLAIM_ID);
  const sent = provider.calls.find(call => call.method === "eth_sendTransaction");
  assert.equal(sent.params[0].to.toLowerCase(), SOURCE_VAULT.toLowerCase());
  assert.equal(sent.params[0].data, `0x9bcf9a03${MARKET_ID.slice(2)}${BigInt("1230000000000000000").toString(16).padStart(64, "0")}`);
});

test("fee claim refuses a receipt without the matching source-vault event", async () => {
  await assert.rejects(() => claimMarketFees({
    provider: createProvider({ matchingEvent: false }),
    account: ACCOUNT,
    sourceVault: SOURCE_VAULT,
    marketId: MARKET_ID,
    amount: "5",
    kind: "backer",
  }), /matching FeeClaimed event/);
});
