import { rpcRequest } from "./rpc-client.mjs";
import { isSystemB } from "./system-b-markets.mjs";
import { getActiveChainVaults } from "./system-b-api.mjs";
const TOKEN_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const ROBINHOOD_CHAIN_ID = "0x1237";
const ARITHMOS_CHAIN_ID = "0x76aaea";
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";

const CONTRACTS = [
  { key: "robinhoodMarketVault", env: "ROBINHOOD_MARKET_VAULT_ADDRESS", chain: "robinhood" },
  { key: "userVaultFactory", env: "ARITHMOS_USER_VAULT_FACTORY_ADDRESS", chain: "arithmos" },
  { key: "marketTokenFactory", env: "ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS", chain: "arithmos" },
  { key: "marketGateway", env: "ARITHMOS_MARKET_GATEWAY_ADDRESS", chain: "arithmos" },
  { key: "backingVault", env: "ARITHMOS_BACKING_VAULT_ADDRESS", chain: "arithmos" },
  { key: "feeBurnReserve", env: "ARITHMOS_FEE_BURN_RESERVE_ADDRESS", chain: "arithmos" },
  { key: "actionVerifier", env: "ARITHMOS_ACTION_VERIFIER_ADDRESS", chain: "arithmos" },
  { key: "nativeFaucet", env: "ARITHMOS_NATIVE_FAUCET_ADDRESS", chain: "arithmos" },
];

const timeoutSignal = () => AbortSignal.timeout(7_000);
const FAUCET_CLAIM_AMOUNT_WEI = 10n * 10n ** 18n;
// A healthy readiness snapshot is reused for this long when a fresh check fails only
// because an RPC or the relayer did not answer, so one hiccup does not disable Markets.
const LAST_GOOD_MAX_AGE_MS = 5 * 60_000;
const lastGoodByFetch = new WeakMap();
// A created Ledger (UserVault) is permanent, so once seen it is remembered and reported
// even when a later read fails. Otherwise an RPC hiccup looks like "no Ledger" and the
// app wrongly asks the user to create one again.
const knownLedgersByFetch = new WeakMap();
const MAX_KNOWN_LEDGERS = 50_000;

async function rpc(fetchImpl, url, method, params) {
  return rpcRequest(fetchImpl, url, method, params, { timeoutMs: 7000, attempts: 2, isValid: payload => "result" in payload });
}

async function marketRelayerCapabilities(fetchImpl, env) {
  const baseUrl = env.ARITHMOS_MARKET_RELAYER_URL;
  const apiToken = env.ARITHMOS_MARKET_USER_API_TOKEN || "";
  if (!baseUrl || apiToken.length < 32) return false;
  try {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return false;
    }
    const response = await fetchImpl(`${url.toString().replace(/\/$/, "")}/healthz`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: timeoutSignal(),
    });
    // A relayer that answers with an error is treated as a temporary outage (null),
    // not as "not configured" (false), so the last healthy snapshot can cover it.
    if (!response.ok) return null;
    const payload = await response.json();
    if (payload?.status !== "ok") return null;
    return {
      userLedgerSetupEnabled: payload?.userLedgerSetupEnabled === true,
      faucetClaimEnabled: payload?.faucetClaimEnabled === true,
      marketDepositsEnabled: payload?.marketDepositsEnabled === true,
      marketRegistrationEnabled: payload?.marketRegistrationEnabled === true,
      userActionsEnabled: payload?.userActionsEnabled === true,
      relayerAddress: typeof payload?.relayerAddress === "string" && TOKEN_ADDRESS_PATTERN.test(payload.relayerAddress)
        ? payload.relayerAddress
        : null,
    };
  } catch {
    return null;
  }
}

async function actionAuthServiceReady(fetchImpl, env) {
  const baseUrl = env.ARITHMOS_ACTION_AUTH_URL || "";
  const apiToken = env.ARITHMOS_ACTION_AUTH_API_TOKEN || "";
  if (!baseUrl || apiToken.length < 32) return false;
  try {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return false;
    const response = await fetchImpl(`${url.toString().replace(/\/$/, "")}/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: timeoutSignal(),
    });
    if (!response.ok) return false;
    const payload = await response.json();
    return payload?.ok === true && String(payload?.chainId) === "7777002";
  } catch {
    return false;
  }
}

function contractState(address, chainId, expectedChainId) {
  if (!address) return { status: "not-configured" };
  if (!TOKEN_ADDRESS_PATTERN.test(address)) return { status: "invalid-configuration" };
  if (chainId === null) return { status: "unavailable" };
  if (chainId !== expectedChainId) return { status: "wrong-chain" };
  return { status: "unverified", address };
}

export async function getMarketReadiness({ fetchImpl = fetch, env = process.env, owner = "" } = {}) {
  const robinhoodRpcUrl = env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL;
  const arithmosRpcUrl = env.ARITHMOS_RPC_URL ?? DEFAULT_ARITHMOS_RPC_URL;
  const chainResults = await Promise.all([
    rpc(fetchImpl, robinhoodRpcUrl, "eth_chainId", []).catch(() => null),
    rpc(fetchImpl, arithmosRpcUrl, "eth_chainId", []).catch(() => null),
  ]);
  const chainIds = {
    robinhood: typeof chainResults[0] === "string" ? chainResults[0].toLowerCase() : null,
    arithmos: typeof chainResults[1] === "string" ? chainResults[1].toLowerCase() : null,
  };
  const contracts = {};

  await Promise.all(CONTRACTS.map(async ({ key, env: envKey, chain }) => {
    const expectedChainId = chain === "robinhood" ? ROBINHOOD_CHAIN_ID : ARITHMOS_CHAIN_ID;
    const state = contractState(env[envKey], chainIds[chain], expectedChainId);
    if (state.status !== "unverified") {
      contracts[key] = state;
      return;
    }
    try {
      const rpcUrl = chain === "robinhood" ? robinhoodRpcUrl : arithmosRpcUrl;
      const code = await rpc(fetchImpl, rpcUrl, "eth_getCode", [state.address, "latest"]);
      contracts[key] = typeof code === "string" && /^0x[0-9a-f]+$/i.test(code) && !/^0x0*$/i.test(code)
        ? { status: "deployed", address: state.address }
        : { status: "not-deployed", address: state.address };
    } catch {
      contracts[key] = { status: "unavailable", address: state.address };
    }
  }));

  let allChainsVerified = chainIds.robinhood === ROBINHOOD_CHAIN_ID && chainIds.arithmos === ARITHMOS_CHAIN_ID;
    let [relayerCapabilities, actionAuthReady] = await Promise.all([
    marketRelayerCapabilities(fetchImpl, env),
    actionAuthServiceReady(fetchImpl, env),
  ]);
  // A chain or service that did not answer is a temporary outage, not a configuration change.
  const chainUnavailable = chainIds.robinhood === null || chainIds.arithmos === null;
  const contractsUnavailable = Object.values(contracts).some(state => state.status === "unavailable");
  const relayerUnavailable = relayerCapabilities === null;
  const freshlyHealthy = allChainsVerified && !contractsUnavailable && relayerCapabilities;
  const cacheKey = typeof fetchImpl === "function" ? fetchImpl : null;
  let usedLastGood = false;
  if (cacheKey && freshlyHealthy) {
    lastGoodByFetch.set(cacheKey, {
      at: Date.now(),
      chainIds: { ...chainIds },
      contracts: structuredClone(contracts),
      relayerCapabilities,
      actionAuthReady,
    });
  } else if (cacheKey && (chainUnavailable || contractsUnavailable || relayerUnavailable || !actionAuthReady)) {
    const lastGood = lastGoodByFetch.get(cacheKey);
    if (lastGood && Date.now() - lastGood.at < LAST_GOOD_MAX_AGE_MS) {
      usedLastGood = true;
      if (chainUnavailable) {
        chainIds.robinhood ??= lastGood.chainIds.robinhood;
        chainIds.arithmos ??= lastGood.chainIds.arithmos;
        allChainsVerified = chainIds.robinhood === ROBINHOOD_CHAIN_ID && chainIds.arithmos === ARITHMOS_CHAIN_ID;
      }
      for (const [key, state] of Object.entries(contracts)) {
        if (state.status === "unavailable" && lastGood.contracts[key]) contracts[key] = lastGood.contracts[key];
      }
      if (relayerUnavailable) relayerCapabilities = lastGood.relayerCapabilities;
      if (!actionAuthReady) actionAuthReady = lastGood.actionAuthReady;
    }
  }
  const temporarilyUnavailable = !usedLastGood && (chainUnavailable || contractsUnavailable || relayerUnavailable);
  const allCoreContractsDeployed = [
    "robinhoodMarketVault",
    "userVaultFactory",
    "marketTokenFactory",
    "marketGateway",
    "backingVault",
    "feeBurnReserve",
    "actionVerifier",
  ].every(key => contracts[key].status === "deployed");
  const userLedgerSetupEnabled = allChainsVerified
    && allCoreContractsDeployed
    && Boolean(relayerCapabilities?.userLedgerSetupEnabled && relayerCapabilities.relayerAddress);
  // An unfunded faucet would accept the click and then fail, so it is shown as not ready.
  // A failed balance read does not block the claim; the relayer re-checks the balance anyway.
  let faucetFunded = null;
  if (contracts.nativeFaucet.status === "deployed") {
    try {
      const balance = await rpc(fetchImpl, arithmosRpcUrl, "eth_getBalance", [contracts.nativeFaucet.address, "latest"]);
      faucetFunded = BigInt(balance) >= FAUCET_CLAIM_AMOUNT_WEI;
    } catch {
      faucetFunded = null;
    }
  }
  const faucetClaimEnabled = allChainsVerified
    && contracts.nativeFaucet.status === "deployed"
    && faucetFunded !== false
    && Boolean(relayerCapabilities?.faucetClaimEnabled && relayerCapabilities.relayerAddress);
  const marketDepositsEnabled = allChainsVerified
    && [
      "robinhoodMarketVault",
      "userVaultFactory",
      "marketTokenFactory",
      "marketGateway",
      "backingVault",
    ].every(key => contracts[key].status === "deployed")
    && relayerCapabilities?.marketDepositsEnabled === true;
  const marketRegistrationEnabled = allChainsVerified
    && [
      "robinhoodMarketVault",
      "marketTokenFactory",
    ].every(key => contracts[key].status === "deployed")
    && relayerCapabilities?.marketRegistrationEnabled === true;
  const userActionsEnabled = allChainsVerified
    && [
      "userVaultFactory",
      "marketTokenFactory",
      "marketGateway",
      "backingVault",
      "actionVerifier",
    ].every(key => contracts[key].status === "deployed")
    && relayerCapabilities?.userActionsEnabled === true
    && actionAuthReady;
  let vault = { status: owner ? "factory-unavailable" : "not-connected" };
  const knownLedgers = typeof fetchImpl === "function"
    ? (knownLedgersByFetch.get(fetchImpl) ?? knownLedgersByFetch.set(fetchImpl, new Map()).get(fetchImpl))
    : new Map();
  const ownerKey = owner.toLowerCase();
  let userLedgerNonces = null;
  let userLedgerKeyHash = null;
  let faucetClaimed = false;
  if (owner && !TOKEN_ADDRESS_PATTERN.test(owner)) {
    vault = { status: "invalid-owner" };
  } else if (owner && contracts.userVaultFactory.status === "deployed") {
    const ownerWord = owner.slice(2).toLowerCase().padStart(64, "0");
    try {
      const result = await rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
        { to: contracts.userVaultFactory.address, data: `0x0709df45${ownerWord}` },
        "latest",
      ]);
      const address = typeof result === "string" && /^0x[0-9a-f]{64}$/i.test(result)
        ? `0x${result.slice(-40)}`
        : null;
      vault = !address || /^0x0{40}$/i.test(address)
        ? { status: "not-created" }
        : { status: "created", address };
    } catch {
      vault = { status: "unavailable" };
    }
    if (contracts.actionVerifier.status === "deployed") {
      try {
        const [factoryNonce, verifierNonce, keyHashWord] = await Promise.all([
          rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
            { to: contracts.userVaultFactory.address, data: `0x7ecebe00${ownerWord}` },
            "latest",
          ]),
          rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
            { to: contracts.actionVerifier.address, data: `0x12e0569a${ownerWord}` },
            "latest",
          ]),
          // registeredKeyHash(address): lets a restored backup be checked against the chain.
          rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
            { to: contracts.actionVerifier.address, data: `0xa605aeee${ownerWord}` },
            "latest",
          ]).catch(() => null),
        ]);
        userLedgerNonces = {
          factory: BigInt(factoryNonce).toString(),
          actionVerifier: BigInt(verifierNonce).toString(),
        };
        userLedgerKeyHash = typeof keyHashWord === "string" && /^0x[0-9a-f]{64}$/i.test(keyHashWord)
          ? (/^0x0{64}$/i.test(keyHashWord) ? null : keyHashWord.toLowerCase())
          : null;
      } catch {
        userLedgerNonces = null;
      }
    }
    if (contracts.nativeFaucet.status === "deployed") {
      try {
        const claimedWord = await rpc(fetchImpl, arithmosRpcUrl, "eth_call", [
          { to: contracts.nativeFaucet.address, data: `0x73b2e80e${ownerWord}` },
          "latest",
        ]);
        faucetClaimed = typeof claimedWord === "string" && /^0x[0-9a-f]+$/i.test(claimedWord) && BigInt(claimedWord) !== 0n;
      } catch {
        faucetClaimed = false;
      }
    }
  }
  if (owner && vault.status === "created") {
    if (knownLedgers.size >= MAX_KNOWN_LEDGERS) knownLedgers.clear();
    knownLedgers.set(ownerKey, vault.address);
  } else if (owner && (vault.status === "unavailable" || vault.status === "factory-unavailable") && knownLedgers.has(ownerKey)) {
    vault = { status: "created", address: knownLedgers.get(ownerKey) };
  }
  let sourceVaults = null;
  if (isSystemB(env)) {
    sourceVaults = await getActiveChainVaults({ env, fetchImpl }).catch(() => null);
  }
  return {
    system: isSystemB(env) ? "B" : "A",
    sourceVaults,
    status: allChainsVerified && allCoreContractsDeployed ? "contracts-ready" : "read-only",
    chains: {
      robinhood: {
        expectedChainId: 4663,
        observedChainId: chainIds.robinhood ? Number.parseInt(chainIds.robinhood, 16) : null,
        status: chainIds.robinhood === ROBINHOOD_CHAIN_ID ? "ready" : chainIds.robinhood ? "wrong-chain" : "unavailable",
      },
      arithmos: {
        expectedChainId: 7_777_002,
        observedChainId: chainIds.arithmos ? Number.parseInt(chainIds.arithmos, 16) : null,
        status: chainIds.arithmos === ARITHMOS_CHAIN_ID ? "ready" : chainIds.arithmos ? "wrong-chain" : "unavailable",
      },
    },
    contracts,
    vault,
    userLedgerNonces,
    userLedgerKeyHash,
    userLedgerRelayerAddress: userLedgerSetupEnabled ? relayerCapabilities.relayerAddress : null,
    faucetClaimEnabled,
    faucetFunded,
    faucetClaimed,
    temporarilyUnavailable,
    marketDepositsEnabled,
    marketRegistrationEnabled,
    userActionsEnabled,
    writesEnabled: false,
    userLedgerSetupEnabled,
    reason: temporarilyUnavailable
      ? "A network RPC or the Markets relayer did not answer just now. Transactions are paused for a moment; try again shortly."
      : allChainsVerified && allCoreContractsDeployed
      ? "Contract addresses are deployed. User transaction flows remain disabled until their server-side authorization and relayer checks pass."
      : "Market transactions are disabled because the complete, verified mainnet contract set is not configured.",
  };
}
