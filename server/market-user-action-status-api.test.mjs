import assert from "node:assert/strict";
import test from "node:test";
import { getMarketUserActionStatus } from "./market-user-action-status-api.mjs";

const OWNER = "0x0000000000000000000000000000000000000044";
const RECIPIENT = "0x0000000000000000000000000000000000000077";
const GATEWAY = "0x0000000000000000000000000000000000000055";
const SOURCE_VAULT = "0x0000000000000000000000000000000000000066";
const TX_HASH = `0x${"a1".repeat(32)}`;
const REQUEST_ID = `0x${"b2".repeat(32)}`;
const MARKET_ID = `0x${"c3".repeat(32)}`;
const EVENT = "0x70a34f78d3802c2d0300f5c8a07c3990dab21c5744fcc36d0d4e69db63e887d3";
const env = {
  ARITHMOS_MARKET_GATEWAY_ADDRESS: GATEWAY,
  ROBINHOOD_MARKET_VAULT_ADDRESS: SOURCE_VAULT,
};

function word(value) {
  return BigInt(value).toString(16).padStart(64, "0");
}

function addressWord(address) {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

const SOURCE_TX_HASH = `0x${"d4".repeat(32)}`;

function createFetch({ sourceReleased = false, sourceCancelled = false, status = 1 } = {}) {
  return async (url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === "eth_blockNumber") return { ok: true, json: async () => ({ result: "0x100" }) };
    if (request.method === "eth_getLogs") return { ok: true, json: async () => ({ result: [{ transactionHash: SOURCE_TX_HASH }] }) };
    if (request.method === "eth_chainId") return { ok: true, json: async () => ({ result: String(url).includes("robinhood") ? "0x1237" : "0x76aaea" }) };
    if (request.method === "eth_getTransactionReceipt") return { ok: true, json: async () => ({ result: {
      status: "0x1",
      logs: [{
        address: GATEWAY,
        topics: [EVENT, REQUEST_ID, MARKET_ID, `0x${OWNER.slice(2).toLowerCase().padStart(64, "0")}`],
      }],
    } }) };
    if (request.method === "eth_call") {
      const data = request.params[0].data;
      if (data.startsWith("0xfa07aa2b")) {
        const pending = [
          MARKET_ID.slice(2),
          "0".repeat(64),
          addressWord("0x0000000000000000000000000000000000000001"),
          addressWord(OWNER),
          addressWord("0x0000000000000000000000000000000000000002"),
          addressWord(RECIPIENT),
          word(10_000),
          word(100),
          word(9_900),
          word(1_700_000_000),
          word(0),
          word(status),
        ].map(value => value.replace(/^0x/, "")).join("");
        return { ok: true, json: async () => ({ result: `0x${pending}` }) };
      }
      if (data.startsWith("0xfd56a0c4")) return { ok: true, json: async () => ({ result: `0x${word(sourceReleased ? 1 : 0)}` }) };
      if (data.startsWith("0x6e8ffc37")) return { ok: true, json: async () => ({ result: `0x${word(sourceCancelled ? 1 : 0)}` }) };
    }
    throw new Error(`Unexpected ${request.method}`);
  };
}

test("return status distinguishes Arithmos request, Robinhood release, and finalization", async () => {
  const waiting = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch(),
  });
  assert.equal(waiting.payload.status, "waiting-for-robinhood");
  assert.equal(waiting.payload.requestId, REQUEST_ID);
  assert.equal(waiting.payload.recipient, RECIPIENT);

  const released = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch({ sourceReleased: true }),
  });
  assert.equal(released.payload.status, "source-released");

  const completed = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env,
    fetchImpl: createFetch({ status: 2 }),
  });
  assert.equal(completed.payload.status, "completed");
});

test("return status rejects a gateway event from another wallet", async () => {
  const result = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: RECIPIENT,
    env,
    fetchImpl: createFetch(),
  });
  assert.equal(result.statusCode, 404);
  assert.equal(result.payload.status, "not-a-return");
});

test("Robinhood release transaction stays visible after Arithmos finalizes the return", async () => {
  const envWithStart = { ...env, ROBINHOOD_MARKET_VAULT_START_BLOCK: "1" };
  const released = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env: envWithStart,
    fetchImpl: createFetch({ sourceReleased: true }),
  });
  assert.equal(released.payload.status, "source-released");
  assert.equal(released.payload.sourceReleased, true);
  assert.equal(released.payload.sourceTransactionHash, SOURCE_TX_HASH);

  const completed = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env: envWithStart,
    fetchImpl: createFetch({ status: 2 }),
  });
  assert.equal(completed.payload.status, "completed");
  assert.equal(completed.payload.sourceReleased, true);
  assert.equal(completed.payload.sourceTransactionHash, SOURCE_TX_HASH);

  const waiting = await getMarketUserActionStatus({
    transactionHash: TX_HASH,
    owner: OWNER,
    env: envWithStart,
    fetchImpl: createFetch(),
  });
  assert.equal(waiting.payload.sourceReleased, false);
  assert.equal(waiting.payload.sourceTransactionHash, undefined);
});
