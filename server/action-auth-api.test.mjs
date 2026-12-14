import assert from "node:assert/strict";
import test from "node:test";
import { requestActionAuthorization } from "./action-auth-api.mjs";

const env = {
  ARITHMOS_ACTION_AUTH_URL: "https://action-auth.example",
  ARITHMOS_ACTION_AUTH_API_TOKEN: "test-only-action-auth-token-with-more-than-32-chars",
};

test("action authorization proxy forwards only allowed public proof fields", async () => {
  let forwardedUrl;
  let forwardedOptions;
  const result = await requestActionAuthorization({
    env,
    body: {
      account: "0x0000000000000000000000000000000000000001",
      actionHash: `0x${"aa".repeat(32)}`,
      publicKey: `0x${"11".repeat(2592)}`,
      mlDsaSignature: `0x${"22".repeat(4627)}`,
      walletSignature: `0x${"33".repeat(65)}`,
      validUntil: 123,
    },
    fetchImpl: async (url, options) => {
      forwardedUrl = url;
      forwardedOptions = options;
      return new Response(JSON.stringify({ authorization: `0x${"ab".repeat(160)}` }), { status: 200 });
    },
  });
  assert.equal(forwardedUrl, "https://action-auth.example/v1/authorize-action");
  assert.match(forwardedOptions.headers.authorization, /^Bearer /);
  assert.equal(result.statusCode, 200);
  assert.ok(result.payload.authorization);
});

test("action authorization proxy rejects passwords and fails closed without service credentials", async () => {
  const secret = await requestActionAuthorization({
    env,
    body: { account: "0x0000000000000000000000000000000000000001", password: "never-forward-this" },
    fetchImpl: async () => { throw new Error("must not be called"); },
  });
  assert.equal(secret.statusCode, 400);
  const notConfigured = await requestActionAuthorization({
    env: {},
    body: { account: "0x0000000000000000000000000000000000000001" },
    fetchImpl: async () => { throw new Error("must not be called"); },
  });
  assert.equal(notConfigured.statusCode, 503);
});
