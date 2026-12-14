import assert from "node:assert/strict";
import test from "node:test";
import { getMarketFeeClaimStatus } from "./market-fee-claim-status-api.mjs";

const OWNER = "0x0000000000000000000000000000000000000044";
const SOURCE_VAULT = "0x0000000000000000000000000000000000000055";
const GATEWAY = "0x0000000000000000000000000000000000000066";
const TX_HASH = `0x${"a1".repeat(32)}`;
const CLAIM_ID = `0x${"b2".repeat(32)}`;
const MARKET_ID = `0x${"c3".repeat(32)}`;
const EVENT = "0x56bcbfb310e9fc84d8e528194f9ecc6f48c25b0dde1b1c9783c811d2d2039c8a";
const env = {
  ROBINHOOD_MARKET_VAULT_ADDRESS: SOURCE_VAULT,
  ARITHMOS_MARKET_GATEWAY_ADDRESS: GATEWAY,
};

function response(result) {
  return { ok: true, json: async () => ({ result }) };
}

function createFetch(processed) {
  return async (url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === "eth_chainId") {
      return response(String(url).includes("robinhood") ? "0x1237" : "0x76aaea");
    }
    if (request.method === "eth_getTransactionReceipt") {
      return response({
        status: "0x1",
        logs: [{
          address: SOURCE_VAULT,
          topics: [
            EVENT,
            CLAIM_ID,
            MARKET_ID,
            `0x${OWNER.slice(2).toLowerCase().padStart(64, "0")}`,
          ],
          data: `0x${"0".repeat(64)}${BigInt(4_000).toString(16).padStart(64, "0")}`,
        }],
      });
    }
    if (request.method === "eth_call") return response(processed ? `0x${"0".repeat(63)}1` : `0x${"0".repeat(64)}`);
    throw new Error(`Unexpected RPC ${request.method}`);
  };
}

test("fee-claim status waits for the matching Arithmos burn", async () => {
  const pending = await getMarketFeeClaimStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch(false),
  });
  assert.equal(pending.payload.status, "relaying");
  assert.equal(pending.payload.claimId, CLAIM_ID);
  assert.equal(pending.payload.amount, "4000");

  const burned = await getMarketFeeClaimStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch(true),
  });
  assert.equal(burned.payload.status, "burned");
});

test("fee-claim status rejects receipts without the connected wallet's claim event", async () => {
  const responseValue = await getMarketFeeClaimStatus({
    transactionHash: TX_HASH,
    owner: "0x0000000000000000000000000000000000000077",
    env,
    fetchImpl: createFetch(false),
  });
  assert.equal(responseValue.statusCode, 404);
  assert.equal(responseValue.payload.status, "not-a-fee-claim");
});
