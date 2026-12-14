import assert from "node:assert/strict";
import test from "node:test";
import { getMarketReadiness } from "./market-readiness-api.mjs";

const ADDRESS = "0x0000000000000000000000000000000000000001";
const CONTRACT_ENV = {
  ROBINHOOD_MARKET_VAULT_ADDRESS: ADDRESS,
  ARITHMOS_USER_VAULT_FACTORY_ADDRESS: ADDRESS,
  ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: ADDRESS,
  ARITHMOS_MARKET_GATEWAY_ADDRESS: ADDRESS,
  ARITHMOS_BACKING_VAULT_ADDRESS: ADDRESS,
  ARITHMOS_FEE_BURN_RESERVE_ADDRESS: ADDRESS,
  ARITHMOS_ACTION_VERIFIER_ADDRESS: ADDRESS,
};

function response(payload) {
  return { ok: true, json: async () => payload };
}

function createFetch({
  sourceChainId = "0x1237",
  destinationChainId = "0x76aaea",
  deployed = true,
  vaultAddress = "0x0000000000000000000000000000000000000000",
  faucetClaimed = false,
  faucetBalance = 100n * 10n ** 18n,
} = {}) {
  return async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === "eth_chainId") {
      return response({ result: String(url).includes("robinhood")
        ? sourceChainId
        : destinationChainId });
    }
    if (body.method === "eth_getBalance") return response({ result: `0x${faucetBalance.toString(16)}` });
    if (body.method === "eth_getCode") return response({ result: deployed ? "0x60016000" : "0x" });
    if (body.method === "eth_call") {
      const data = body.params[0].data;
      if (data.startsWith("0x0709df45")) {
        return response({ result: `0x${vaultAddress.slice(2).padStart(64, "0")}` });
      }
      if (data.startsWith("0x73b2e80e")) {
        return response({ result: `0x${(faucetClaimed ? "1" : "0").padStart(64, "0")}` });
      }
      return response({ result: `0x${"0".repeat(64)}` });
    }
    throw new Error(`Unexpected RPC method ${body.method}`);
  };
}

test("market readiness reports configured live code but keeps writes disabled", async () => {
  const result = await getMarketReadiness({ env: CONTRACT_ENV, fetchImpl: createFetch() });
  assert.equal(result.status, "contracts-ready");
  assert.equal(result.chains.robinhood.status, "ready");
  assert.equal(result.chains.arithmos.status, "ready");
  assert.equal(result.contracts.marketGateway.status, "deployed");
  assert.equal(result.writesEnabled, false);
  assert.equal(result.userLedgerSetupEnabled, false);
});

test("User Ledger setup opens only when both chains, contracts, and the private relayer are ready", async () => {
  const result = await getMarketReadiness({
    env: {
      ...CONTRACT_ENV,
      ARITHMOS_MARKET_RELAYER_URL: "https://market-relayer.example",
      ARITHMOS_MARKET_USER_API_TOKEN: "test-only-token-with-at-least-32-characters",
      ARITHMOS_NATIVE_FAUCET_ADDRESS: ADDRESS,
      ARITHMOS_ACTION_AUTH_URL: "https://action-auth.example",
      ARITHMOS_ACTION_AUTH_API_TOKEN: "test-only-action-auth-token-with-at-least-32-chars",
    },
    fetchImpl: async (url, options) => {
      if (options.method === "GET") {
        if (String(url).includes("action-auth")) {
          return response({ ok: true, chainId: "7777002" });
        }
        return response({
          status: "ok",
          userLedgerSetupEnabled: true,
          faucetClaimEnabled: true,
          marketDepositsEnabled: true,
          marketRegistrationEnabled: true,
          userActionsEnabled: true,
          relayerAddress: "0x0000000000000000000000000000000000000009",
        });
      }
      return createFetch()(url, options);
    },
  });
  assert.equal(result.userLedgerSetupEnabled, true);
  assert.equal(result.faucetClaimEnabled, true);
  assert.equal(result.marketDepositsEnabled, true);
  assert.equal(result.marketRegistrationEnabled, true);
  assert.equal(result.userActionsEnabled, true);
  assert.equal(result.writesEnabled, false);

  const unavailableRelayer = await getMarketReadiness({
    env: {
      ...CONTRACT_ENV,
      ARITHMOS_MARKET_RELAYER_URL: "https://market-relayer.example",
      ARITHMOS_MARKET_USER_API_TOKEN: "test-only-token-with-at-least-32-characters",
    },
    fetchImpl: async (url, options) => {
      if (options.method === "GET") return response({ status: "ok", userLedgerSetupEnabled: false });
      return createFetch()(url, options);
    },
  });
  assert.equal(unavailableRelayer.userLedgerSetupEnabled, false);
});

test("a connected EOA is mapped only to the deployed UserVault factory result", async () => {
  const owner = "0x0000000000000000000000000000000000000002";
  const userVault = "0x0000000000000000000000000000000000000003";
  const result = await getMarketReadiness({
    env: { ...CONTRACT_ENV, ARITHMOS_NATIVE_FAUCET_ADDRESS: ADDRESS },
    owner,
    fetchImpl: createFetch({ vaultAddress: userVault, faucetClaimed: true }),
  });
  assert.equal(result.vault.status, "created");
  assert.equal(result.vault.address?.toLowerCase(), userVault);
  assert.equal(result.faucetClaimed, true);
  assert.deepEqual(result.userLedgerNonces, { factory: "0", actionVerifier: "0" });

  const missing = await getMarketReadiness({
    env: {},
    owner,
    fetchImpl: createFetch(),
  });
  assert.equal(missing.vault.status, "factory-unavailable");
});

test("missing contract configuration is shown as read-only instead of silently falling back", async () => {
  const result = await getMarketReadiness({ env: {}, fetchImpl: createFetch() });
  assert.equal(result.status, "read-only");
  assert.equal(result.contracts.userVaultFactory.status, "not-configured");
  assert.equal(result.writesEnabled, false);
});

test("wrong chain IDs and missing bytecode are distinguished from deployed contracts", async () => {
  const wrongChain = await getMarketReadiness({
    env: CONTRACT_ENV,
    fetchImpl: createFetch({ destinationChainId: "0x1" }),
  });
  assert.equal(wrongChain.chains.arithmos.status, "wrong-chain");
  assert.equal(wrongChain.contracts.marketGateway.status, "wrong-chain");

  const missingCode = await getMarketReadiness({
    env: CONTRACT_ENV,
    fetchImpl: createFetch({ deployed: false }),
  });
  assert.equal(missingCode.contracts.marketGateway.status, "not-deployed");
  assert.equal(missingCode.writesEnabled, false);
});

const RELAYER_ENV = {
  ...CONTRACT_ENV,
  ARITHMOS_NATIVE_FAUCET_ADDRESS: ADDRESS,
  ARITHMOS_MARKET_RELAYER_URL: "https://relayer.example",
  ARITHMOS_MARKET_USER_API_TOKEN: "t".repeat(40),
};
const CAPS = {
  status: "ok", userLedgerSetupEnabled: true, faucetClaimEnabled: true, marketDepositsEnabled: true,
  marketRegistrationEnabled: true, userActionsEnabled: true, relayerAddress: ADDRESS,
};

function relayerFetch({ relayerDown = false, robinhoodDown = false, faucetBalance } = {}) {
  const rpcFetch = createFetch({ faucetBalance });
  return async (url, options) => {
    if (String(url).endsWith("/healthz")) {
      if (relayerDown) return { ok: false, status: 503, json: async () => ({ status: "degraded" }) };
      return response(CAPS);
    }
    if (robinhoodDown && String(url).includes("robinhood")) return { ok: false, status: 520, json: async () => ({}) };
    return rpcFetch(url, options);
  };
}

test("a short RPC or relayer outage reuses the last healthy snapshot instead of disabling Markets", async () => {
  let down = false;
  const healthy = relayerFetch();
  const flaky = relayerFetch({ relayerDown: true, robinhoodDown: true });
  const fetchImpl = (url, options) => (down ? flaky : healthy)(url, options);
  const first = await getMarketReadiness({ env: RELAYER_ENV, fetchImpl });
  assert.equal(first.marketRegistrationEnabled, true);
  assert.equal(first.temporarilyUnavailable, false);
  down = true;
  const second = await getMarketReadiness({ env: RELAYER_ENV, fetchImpl });
  assert.equal(second.marketRegistrationEnabled, true);
  assert.equal(second.marketDepositsEnabled, true);
  assert.equal(second.temporarilyUnavailable, false);
});

test("an outage with no healthy snapshot is reported as temporary, not as missing configuration", async () => {
  const result = await getMarketReadiness({ env: RELAYER_ENV, fetchImpl: relayerFetch({ relayerDown: true }) });
  assert.equal(result.marketRegistrationEnabled, false);
  assert.equal(result.temporarilyUnavailable, true);
  assert.match(result.reason, /did not answer/);
});

test("an unfunded faucet is not offered for claiming", async () => {
  const result = await getMarketReadiness({ env: RELAYER_ENV, fetchImpl: relayerFetch({ faucetBalance: 0n }) });
  assert.equal(result.faucetFunded, false);
  assert.equal(result.faucetClaimEnabled, false);
  const funded = await getMarketReadiness({ env: RELAYER_ENV, fetchImpl: relayerFetch() });
  assert.equal(funded.faucetFunded, true);
  assert.equal(funded.faucetClaimEnabled, true);
});

test("a Ledger seen once stays reported as created when a later read fails", async () => {
  const owner = "0x00000000000000000000000000000000000000aa";
  const userVault = "0x00000000000000000000000000000000000000bb";
  let failing = false;
  const base = createFetch({ vaultAddress: userVault });
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    if (failing && body.method === "eth_call") return { ok: false, status: 429, json: async () => ({}) };
    return base(url, options);
  };
  const first = await getMarketReadiness({ env: CONTRACT_ENV, fetchImpl, owner });
  assert.equal(first.vault.status, "created");
  failing = true;
  const second = await getMarketReadiness({ env: CONTRACT_ENV, fetchImpl, owner });
  assert.deepEqual(second.vault, { status: "created", address: userVault });
});
