import assert from "node:assert/strict";
import test from "node:test";
import {
  getMarketRegistrationAttestations,
  relayNativeFaucetClaim,
  relayUserLedgerSetup,
} from "./user-ledger-api.mjs";

const TOKEN = "test-only-user-ledger-token-with-32-characters";
const body = {
  account: "0x0000000000000000000000000000000000000001",
  publicKeyHash: `0x${"01".repeat(32)}`,
  createDeadline: 1_800_000_000,
  registerDeadline: 1_800_000_000,
  createSignature: `0x${"01".repeat(65)}`,
  registerSignature: `0x${"02".repeat(65)}`,
};

test("User Ledger proxy forwards browser signatures only to the private relayer", async () => {
  let forwarded;
  const result = await relayUserLedgerSetup({
    body,
    env: { ARITHMOS_MARKET_RELAYER_URL: "https://market-relayer.example", ARITHMOS_MARKET_USER_API_TOKEN: TOKEN },
    fetchImpl: async (url, options) => {
      forwarded = { url, options };
      return new Response(JSON.stringify({ status: "confirmed", transactions: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, "confirmed");
  assert.equal(forwarded.url, "https://market-relayer.example/transactions/user-ledger");
  assert.equal(forwarded.options.headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(forwarded.options.body), body);
  assert.equal(forwarded.options.signal.aborted, false);
});

test("native faucet claims use the dedicated relayer endpoint and preserve the confirmed hash", async () => {
  let forwardedUrl = "";
  const result = await relayNativeFaucetClaim({
    body: { account: body.account, deadline: 1_800_000_000, signature: `0x${"03".repeat(65)}` },
    env: { ARITHMOS_MARKET_RELAYER_URL: "https://market-relayer.example", ARITHMOS_MARKET_USER_API_TOKEN: TOKEN },
    fetchImpl: async (url) => {
      forwardedUrl = url;
      return new Response(JSON.stringify({
        status: "confirmed",
        transaction: { hash: `0x${"ab".repeat(32)}`, status: "confirmed", blockNumber: 23 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(forwardedUrl, "https://market-relayer.example/transactions/faucet/claim");
  assert.equal(result.payload.transaction.hash, `0x${"ab".repeat(32)}`);
});

test("market registration attestations use the private relayer proxy", async () => {
  let upstreamUrl;
  let upstreamHeaders;
  const result = await getMarketRegistrationAttestations({
    env: {
      ARITHMOS_MARKET_RELAYER_URL: "https://relayer.example",
      ARITHMOS_MARKET_USER_API_TOKEN: "test-only-token-with-at-least-32-characters",
    },
    body: { token: "0x01" },
    fetchImpl: async (url, options) => {
      upstreamUrl = url;
      upstreamHeaders = options.headers;
      return new Response(JSON.stringify({ status: "attested", signatures: ["sig1", "sig2"] }), { status: 200 });
    },
  });
  assert.equal(upstreamUrl, "https://relayer.example/transactions/market-registration-attestations");
  assert.match(upstreamHeaders.authorization, /^Bearer /);
  assert.deepEqual(result.payload.signatures, ["sig1", "sig2"]);
});

test("User Ledger proxy fails closed when the relayer credentials are missing or malformed", async () => {
  const missing = await relayUserLedgerSetup({ body, env: {}, fetchImpl: async () => assert.fail("Must not call fetch.") });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.payload.status, "not-configured");

  const malformed = await relayUserLedgerSetup({
    body,
    env: {
      ARITHMOS_MARKET_RELAYER_URL: "https://user:pass@market-relayer.example",
      ARITHMOS_MARKET_USER_API_TOKEN: TOKEN,
    },
    fetchImpl: async () => assert.fail("Must not call fetch."),
  });
  assert.equal(malformed.statusCode, 503);
});

test("User Ledger proxy preserves partial on-chain transaction results", async () => {
  const result = await relayUserLedgerSetup({
    body,
    env: { ARITHMOS_MARKET_RELAYER_URL: "https://market-relayer.example", ARITHMOS_MARKET_USER_API_TOKEN: TOKEN },
    fetchImpl: async () => new Response(JSON.stringify({
      status: "partial",
      vaultAddress: "0x0000000000000000000000000000000000000004",
      transactions: [{ step: "create-user-ledger", status: "confirmed", hash: `0x${"ab".repeat(32)}` }],
    }), {
      status: 207,
      headers: { "content-type": "application/json" },
    }),
  });
  assert.equal(result.statusCode, 207);
  assert.equal(result.payload.status, "partial");
  assert.equal(result.payload.transactions.length, 1);
});
