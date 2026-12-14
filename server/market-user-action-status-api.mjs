import { rpcRequest } from "./rpc-client.mjs";
import { isSystemB, sourceRpc as systemBSourceRpc, sourceVaultFor } from "./system-b-markets.mjs";
import { chainById } from "./system-b-chains.mjs";
const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;
const ARITHMOS_CHAIN_ID = "0x76aaea";
const ROBINHOOD_CHAIN_ID = "0x1237";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const RETURN_REQUESTED_TOPIC = "0x70a34f78d3802c2d0300f5c8a07c3990dab21c5744fcc36d0d4e69db63e887d3";
const RETURN_RELEASED_TOPIC = "0x942b65ced80b224896ae58316905d8dfbca05627405976e24275915ad81601b7";

async function rpc(fetchImpl, url, method, params) {
  return rpcRequest(fetchImpl, url, method, params, { timeoutMs: 8000, attempts: 3, isValid: payload => "result" in payload });
}

function result(statusCode, status, message, extra = {}) {
  return { statusCode, payload: { status, message, ...extra } };
}

function indexedOwner(owner) {
  return `0x${owner.slice(2).toLowerCase().padStart(64, "0")}`;
}

function word(data, index) {
  const value = data.slice(2 + index * 64, 2 + (index + 1) * 64);
  if (!/^[0-9a-fA-F]{64}$/.test(value)) throw new Error("Pending return data is malformed.");
  return value;
}

async function findSourceReleaseTransaction(fetchImpl, robinhoodRpc, sourceVault, requestId, env, srcRpc) {
  if (srcRpc) {
    // System B: public RPCs cap log ranges, so only the recent window is searched.
    try {
      const latest = BigInt(await srcRpc("eth_blockNumber", []));
      const from = latest > 5_000n ? latest - 5_000n : 0n;
      const logs = await srcRpc("eth_getLogs", [{ address: sourceVault, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${latest.toString(16)}`, topics: [RETURN_RELEASED_TOPIC, requestId] }]);
      if (Array.isArray(logs) && logs.length && typeof logs[0].transactionHash === "string") return logs[0].transactionHash;
    } catch {
      // The processed flag stays authoritative.
    }
    return undefined;
  }
  const sourceStartBlock = env.ROBINHOOD_MARKET_VAULT_START_BLOCK || "";
  if (!/^\d+$/.test(sourceStartBlock)) return undefined;
  try {
    const latest = await rpc(fetchImpl, robinhoodRpc, "eth_blockNumber", []);
    const logs = await rpc(fetchImpl, robinhoodRpc, "eth_getLogs", [{
      address: sourceVault,
      fromBlock: `0x${Number(sourceStartBlock).toString(16)}`,
      toBlock: latest,
      topics: [RETURN_RELEASED_TOPIC, requestId],
    }]);
    if (Array.isArray(logs) && logs.length && typeof logs[0].transactionHash === "string") return logs[0].transactionHash;
  } catch {
    // The on-chain processed flag remains authoritative when historical log lookup is unavailable.
  }
  return undefined;
}

export async function getMarketUserActionStatus({
  transactionHash,
  owner,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  if (typeof transactionHash !== "string" || !HASH_PATTERN.test(transactionHash)
    || typeof owner !== "string" || !ADDRESS_PATTERN.test(owner)) {
    return result(400, "invalid", "Provide a valid Arithmos transaction hash and wallet address.");
  }
  const gateway = env.ARITHMOS_MARKET_GATEWAY_ADDRESS || "";
  const systemB = isSystemB(env);
  if (systemB) return getSystemBUserActionStatus({ transactionHash, owner, fetchImpl, env, gateway });
  const sourceVault = env.ROBINHOOD_MARKET_VAULT_ADDRESS || "";
  if (!ADDRESS_PATTERN.test(gateway) || !ADDRESS_PATTERN.test(sourceVault)) {
    return result(503, "not-configured", "Return settlement is unavailable until both bridge contracts are configured.");
  }
  const arithmosRpc = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  const robinhoodRpc = env.ROBINHOOD_RPC_URL || DEFAULT_ROBINHOOD_RPC_URL;
  try {
    const [arithmosChain, robinhoodChain, receipt] = await Promise.all([
      rpc(fetchImpl, arithmosRpc, "eth_chainId", []),
      rpc(fetchImpl, robinhoodRpc, "eth_chainId", []),
      rpc(fetchImpl, arithmosRpc, "eth_getTransactionReceipt", [transactionHash]),
    ]);
    if (String(arithmosChain).toLowerCase() !== ARITHMOS_CHAIN_ID
      || String(robinhoodChain).toLowerCase() !== ROBINHOOD_CHAIN_ID) {
      return result(503, "unavailable", "A configured RPC returned the wrong chain.");
    }
    if (!receipt) return result(200, "pending-arithmos", "Waiting for the Arithmos action receipt.", { transactionHash });
    if (receipt.status !== "0x1" && receipt.status !== "0x01") {
      return result(200, "failed-arithmos", "The Arithmos action reverted.", { transactionHash });
    }
    const log = Array.isArray(receipt.logs) && receipt.logs.find(entry =>
      typeof entry.address === "string"
        && entry.address.toLowerCase() === gateway.toLowerCase()
        && Array.isArray(entry.topics)
        && String(entry.topics[0]).toLowerCase() === RETURN_REQUESTED_TOPIC
        && String(entry.topics[3] || "").toLowerCase() === indexedOwner(owner),
    );
    if (!log) return result(404, "not-a-return", "The confirmed Arithmos action did not request a bridge return.");
    const requestId = String(log.topics[1]);
    const marketId = String(log.topics[2]);
    const pending = await rpc(fetchImpl, arithmosRpc, "eth_call", [
      { to: gateway, data: `0xfa07aa2b${requestId.slice(2)}` },
      "latest",
    ]);
    const pendingData = String(pending);
    if (!/^0x[0-9a-fA-F]{768}$/.test(pendingData)) {
      return result(503, "unavailable", "The live pending-return record is malformed.");
    }
    const pendingMarketId = `0x${word(pendingData, 0)}`;
    const recipient = `0x${word(pendingData, 5).slice(-40)}`;
    const grossAmount = BigInt(`0x${word(pendingData, 6)}`).toString();
    const kind = BigInt(`0x${word(pendingData, 10)}`).toString();
    const status = BigInt(`0x${word(pendingData, 11)}`).toString();
    if (pendingMarketId.toLowerCase() !== marketId.toLowerCase()) {
      return result(503, "unavailable", "Return event and gateway record do not match.");
    }
    if (status === "2") {
      // Finalization on Arithmos happens only after the Robinhood release, so keep reporting the
      // release transaction here; otherwise the UI loses the Robinhood proof once the return finalizes.
      const sourceTransactionHash = await findSourceReleaseTransaction(fetchImpl, robinhoodRpc, sourceVault, requestId, env);
      return result(200, "completed", "The return is finalized on Arithmos and Robinhood released the source tokens.", {
        transactionHash,
        requestId,
        marketId,
        recipient,
        grossAmount,
        kind,
        sourceReleased: true,
        ...(sourceTransactionHash ? { sourceTransactionHash } : {}),
      });
    }
    if (status === "3") {
      return result(200, "cancelled", "The return was cancelled on Arithmos and its market tokens were restored.", {
        transactionHash,
        requestId,
        marketId,
        recipient,
        grossAmount,
        kind,
      });
    }
    if (status !== "1") return result(503, "unavailable", "The gateway has no pending return for this action.");
    const [processed, cancelled] = await Promise.all([
      rpc(fetchImpl, robinhoodRpc, "eth_call", [
        { to: sourceVault, data: `0xfd56a0c4${requestId.slice(2)}` },
        "latest",
      ]),
      rpc(fetchImpl, robinhoodRpc, "eth_call", [
        { to: sourceVault, data: `0x6e8ffc37${requestId.slice(2)}` },
        "latest",
      ]),
    ]);
    const sourceReleased = BigInt(processed) !== 0n;
    const sourceCancelled = BigInt(cancelled) !== 0n;
    const sourceTransactionHash = sourceReleased
      ? await findSourceReleaseTransaction(fetchImpl, robinhoodRpc, sourceVault, requestId, env)
      : undefined;
    if (sourceCancelled) {
      return result(200, "source-cancelled", "Robinhood cancelled this return; the Arithmos mirror can be restored by the attested cancellation flow.", {
        transactionHash,
        requestId,
        marketId,
        recipient,
        grossAmount,
        kind,
      });
    }
    return result(200, sourceReleased ? "source-released" : "waiting-for-robinhood", sourceReleased
      ? "Robinhood released the source tokens. Waiting for Arithmos to finalize and burn the mirrored tokens."
      : "Arithmos confirmed the request. Waiting for the Robinhood release transaction.", {
      transactionHash,
      requestId,
      marketId,
      recipient,
      grossAmount,
      kind,
      sourceReleased,
      ...(sourceTransactionHash ? { sourceTransactionHash } : {}),
    });
  } catch {
    return result(503, "unavailable", "Live return settlement could not be read from both networks.");
  }
}

// System B: the return's source chain comes from its market token. The relayer does not submit the
// source release; the user claims it on the source chain with an attested proof, so a pending return
// reports "awaiting-release" with the log index the proof endpoint needs.
async function getSystemBUserActionStatus({ transactionHash, owner, fetchImpl, env, gateway }) {
  if (!ADDRESS_PATTERN.test(gateway)) return result(503, "not-configured", "Return settlement is unavailable until the gateway is configured.");
  const arithmosRpc = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  try {
    const receipt = await rpc(fetchImpl, arithmosRpc, "eth_getTransactionReceipt", [transactionHash]);
    if (!receipt) return result(200, "pending-arithmos", "Waiting for the Arithmos action receipt.", { transactionHash });
    if (receipt.status !== "0x1" && receipt.status !== "0x01") return result(200, "failed-arithmos", "The Arithmos action reverted.", { transactionHash });
    const log = Array.isArray(receipt.logs) && receipt.logs.find(entry =>
      typeof entry.address === "string"
        && entry.address.toLowerCase() === gateway.toLowerCase()
        && Array.isArray(entry.topics)
        && String(entry.topics[0]).toLowerCase() === RETURN_REQUESTED_TOPIC
        && String(entry.topics[3] || "").toLowerCase() === indexedOwner(owner));
    if (!log) return result(404, "not-a-return", "The confirmed Arithmos action did not request a bridge return.");
    const requestId = String(log.topics[1]);
    const marketId = String(log.topics[2]);
    const logIndex = Number.parseInt(String(log.logIndex), 16);
    const pendingData = String(await rpc(fetchImpl, arithmosRpc, "eth_call", [{ to: gateway, data: `0xfa07aa2b${requestId.slice(2)}` }, "latest"]));
    if (!/^0x[0-9a-fA-F]{768}$/.test(pendingData)) return result(503, "unavailable", "The live pending-return record is malformed.");
    if (`0x${word(pendingData, 0)}`.toLowerCase() !== marketId.toLowerCase()) return result(503, "unavailable", "Return event and gateway record do not match.");
    const token = `0x${word(pendingData, 2).slice(-40)}`;
    const recipient = `0x${word(pendingData, 5).slice(-40)}`;
    const grossAmount = BigInt(`0x${word(pendingData, 6)}`).toString();
    const netAmount = BigInt(`0x${word(pendingData, 8)}`).toString();
    const kind = BigInt(`0x${word(pendingData, 10)}`).toString();
    const status = BigInt(`0x${word(pendingData, 11)}`).toString();
    const sourceChainId = Number(BigInt(await rpc(fetchImpl, arithmosRpc, "eth_call", [{ to: token, data: "0x1544298e" }, "latest"])));
    const chain = chainById(sourceChainId);
    const chainName = chain?.name ?? `Chain ${sourceChainId}`;
    const base = { transactionHash, logIndex, requestId, marketId, recipient, grossAmount, netAmount, kind, sourceChainId, sourceChainName: chainName };
    const sourceVault = await sourceVaultFor(sourceChainId, { env, fetchImpl });
    const srcRpc = (method, params) => systemBSourceRpc(fetchImpl, env, sourceChainId, method, params);
    if (status === "3") return result(200, "cancelled", "The return was cancelled on Arithmos and its market tokens were restored.", base);
    if (status === "2") {
      const sourceTransactionHash = sourceVault ? await findSourceReleaseTransaction(fetchImpl, null, sourceVault, requestId, env, srcRpc) : undefined;
      return result(200, "completed", `The return is finalized on Arithmos and the ${chainName} release is complete.`, {
        ...base, sourceReleased: true, ...(sourceTransactionHash ? { sourceTransactionHash } : {}),
      });
    }
    if (status !== "1" || !sourceVault) return result(503, "unavailable", "The gateway has no pending return for this action.");
    const [processed, cancelled] = await Promise.all([
      srcRpc("eth_call", [{ to: sourceVault, data: `0xfd56a0c4${requestId.slice(2)}` }, "latest"]),
      srcRpc("eth_call", [{ to: sourceVault, data: `0x6e8ffc37${requestId.slice(2)}` }, "latest"]),
    ]);
    if (BigInt(cancelled) !== 0n) {
      return result(200, "source-cancelled", `${chainName} cancelled this return; the Arithmos mirror is restored by the attested cancellation flow.`, base);
    }
    if (BigInt(processed) !== 0n) {
      const sourceTransactionHash = await findSourceReleaseTransaction(fetchImpl, null, sourceVault, requestId, env, srcRpc);
      return result(200, "source-released", `${chainName} released the tokens. Waiting for Arithmos to finalize the return.`, {
        ...base, sourceReleased: true, ...(sourceTransactionHash ? { sourceTransactionHash } : {}),
      });
    }
    return result(200, "awaiting-release", `Arithmos confirmed the request. Claim your tokens on ${chainName} to finish.`, {
      ...base, sourceReleased: false, sourceVault,
    });
  } catch {
    return result(503, "unavailable", "Live return settlement could not be read.");
  }
}
