import assert from "node:assert/strict";
import test from "node:test";
import { getMarketDepositStatus } from "./market-deposit-status-api.mjs";

const SOURCE_VAULT = "0x0000000000000000000000000000000000000011";
const FACTORY = "0x0000000000000000000000000000000000000022";
const GATEWAY = "0x0000000000000000000000000000000000000033";
const OWNER = "0x0000000000000000000000000000000000000044";
const USER_VAULT = "0x0000000000000000000000000000000000000055";
const TX_HASH = `0x${"a1".repeat(32)}`;
const DEPOSIT_ID = `0x${"b2".repeat(32)}`;
const MARKET_ID = `0x${"c3".repeat(32)}`;
const EVENT_TOPIC = "0x866afd2f361e1057f7978ad06337a3a380b03008791747c553f90c3b45196d41";
const env = {
  ROBINHOOD_MARKET_VAULT_ADDRESS: SOURCE_VAULT,
  ARITHMOS_USER_VAULT_FACTORY_ADDRESS: FACTORY,
  ARITHMOS_MARKET_GATEWAY_ADDRESS: GATEWAY,
};

function word(value) {
  return BigInt(value).toString(16).padStart(64, "0");
}

function addressWord(address) {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function createFetch({ processed = false, receipt = true } = {}) {
  return async (url, options) => {
    const body = JSON.parse(options.body);
    const isRobinhood = String(url).includes("robinhood");
    if (body.method === "eth_chainId") return { ok: true, json: async () => ({ result: isRobinhood ? "0x1237" : "0x76aaea" }) };
    if (body.method === "eth_getTransactionReceipt") {
      return {
        ok: true,
        json: async () => ({
          result: receipt ? {
            status: "0x1",
            blockNumber: "0x64",
            logs: [{
              address: SOURCE_VAULT,
              topics: [EVENT_TOPIC, DEPOSIT_ID, MARKET_ID, `0x${addressWord(OWNER)}`],
              data: `0x${addressWord(USER_VAULT)}${word(1_500_000_000_000_000_000n)}${word(1)}${word(7_777_002)}`,
            }],
          } : null,
        }),
      };
    }
    if (body.method === "eth_call") {
      const data = body.params[0].data.toLowerCase();
      let result;
      if (data.startsWith("0x0709df45")) result = `0x${addressWord(USER_VAULT)}`;
      else if (data.startsWith("0x3d4dff7b")) {
        result = `0x${MARKET_ID.slice(2)}${addressWord(OWNER)}${addressWord(USER_VAULT)}${word(1_500_000_000_000_000_000n)}${word(1_700_000_000)}${word(1)}${word(0)}${word(0)}`;
      } else if (data.startsWith("0x40c5faf0")) result = `0x${word(processed ? 1 : 0)}`;
      else if (data.startsWith("0xd1d0847d")) result = `0x${word(0)}`;
      else throw new Error(`Unexpected eth_call ${data}`);
      return { ok: true, json: async () => ({ result }) };
    }
    throw new Error(`Unexpected RPC method ${body.method}`);
  };
}

test("deposit status distinguishes Robinhood-confirmed from Arithmos-credited", async () => {
  const relaying = await getMarketDepositStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch(),
  });
  assert.equal(relaying.payload.status, "relaying");
  assert.equal(relaying.payload.depositId, DEPOSIT_ID);
  assert.equal(relaying.payload.amount, "1500000000000000000");

  const credited = await getMarketDepositStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch({ processed: true }),
  });
  assert.equal(credited.payload.status, "credited");
  assert.equal(credited.payload.destinationVault, USER_VAULT);
});

test("deposit status does not claim success before a source receipt or for another wallet", async () => {
  const pending = await getMarketDepositStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch({ receipt: false }),
  });
  assert.equal(pending.payload.status, "pending-source");

  const otherOwner = "0x0000000000000000000000000000000000000099";
  const mismatched = await getMarketDepositStatus({
    transactionHash: TX_HASH,
    owner: otherOwner,
    env,
    fetchImpl: createFetch(),
  });
  assert.equal(mismatched.statusCode, 404);
  assert.equal(mismatched.payload.status, "not-a-market-deposit");
});
