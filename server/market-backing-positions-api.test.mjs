import assert from "node:assert/strict";
import test from "node:test";
import { getMarketBackingPositions } from "./market-backing-positions-api.mjs";

const OWNER = "0x0000000000000000000000000000000000000044";
const VAULT = "0x0000000000000000000000000000000000000055";
const BACKING = "0x0000000000000000000000000000000000000066";
const USER_FACTORY = "0x0000000000000000000000000000000000000077";
const TOKEN_FACTORY = "0x0000000000000000000000000000000000000088";
const MARKET_TOKEN = "0x0000000000000000000000000000000000000099";
const POSITION_ID = `0x${"b2".repeat(32)}`;
const MARKET_ID = `0x${"c3".repeat(32)}`;
const EVENT_TOPIC = "0xb2d05dc912fd1af56f780da922a8f812e59048e326e9cf2b13cb70f6c1388cf2";
const env = {
  ARITHMOS_BACKING_VAULT_ADDRESS: BACKING,
  ARITHMOS_USER_VAULT_FACTORY_ADDRESS: USER_FACTORY,
  ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: TOKEN_FACTORY,
  ARITHMOS_BACKING_VAULT_START_BLOCK: "100",
};

function word(value) {
  return BigInt(value).toString(16).padStart(64, "0");
}

function addressWord(address) {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function createFetch() {
  return async (_url, options) => {
    const request = JSON.parse(options.body);
    let result;
    if (request.method === "eth_chainId") result = "0x76aaea";
    else if (request.method === "eth_blockNumber") result = "0xc8";
    else if (request.method === "eth_call") {
      const { to, data } = request.params[0];
      if (to === USER_FACTORY && data.startsWith("0x0709df45")) result = `0x${addressWord(VAULT)}`;
      else if (to === BACKING && data.startsWith("0x514ea4bf")) {
        result = `0x${MARKET_ID.slice(2)}${addressWord(OWNER)}${addressWord(VAULT)}${word(5_000_000_000_000_000_000n)}${word(2_000_000_000)}`;
      } else if (to === TOKEN_FACTORY && data.startsWith("0xeeda379a")) result = `0x${addressWord(MARKET_TOKEN)}`;
      else throw new Error(`Unexpected eth_call ${data}`);
    } else if (request.method === "eth_getLogs") {
      result = [{
        topics: [EVENT_TOPIC, POSITION_ID, MARKET_ID, `0x${addressWord(OWNER)}`],
      }];
    } else throw new Error(`Unexpected RPC ${request.method}`);
    return { ok: true, json: async () => ({ result }) };
  };
}

test("backing positions are derived from Arithmos logs and current contract state", async () => {
  const response = await getMarketBackingPositions({
    owner: OWNER,
    env,
    fetchImpl: createFetch(),
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.status, "ok");
  assert.deepEqual(response.payload.positions[0], {
    positionId: POSITION_ID,
    marketId: MARKET_ID,
    marketToken: MARKET_TOKEN,
    userVault: VAULT,
    owner: OWNER,
    amount: "5000000000000000000",
    unlockAt: "2000000000",
  });
});

test("backing positions fail closed when chain contracts or deployment range are missing", async () => {
  const missing = await getMarketBackingPositions({ owner: OWNER, env: {}, fetchImpl: createFetch() });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.payload.status, "not-configured");
  const noLedger = await getMarketBackingPositions({
    owner: OWNER,
    env,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      return { ok: true, json: async () => ({ result: request.method === "eth_chainId" ? "0x76aaea" : request.method === "eth_blockNumber" ? "0xc8" : `0x${"0".repeat(64)}` }) };
    },
  });
  assert.equal(noLedger.payload.status, "no-user-ledger");
});
