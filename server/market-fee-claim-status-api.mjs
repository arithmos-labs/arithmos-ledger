import { rpcRequest } from "./rpc-client.mjs";
import { isSystemB, sourceRpc as systemBSourceRpc, sourceVaultFor } from "./system-b-markets.mjs";
import { chainById } from "./system-b-chains.mjs";
const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;
const ROBINHOOD_CHAIN_ID = "0x1237";
const ARITHMOS_CHAIN_ID = "0x76aaea";
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const FEE_CLAIM_EVENT = "0x56bcbfb310e9fc84d8e528194f9ecc6f48c25b0dde1b1c9783c811d2d2039c8a";

async function rpc(fetchImpl, url, method, params) {
  return rpcRequest(fetchImpl, url, method, params, { timeoutMs: 8000, attempts: 3, isValid: payload => "result" in payload });
}

function result(statusCode, status, message, extra = {}) {
  return { statusCode, payload: { status, message, ...extra } };
}

export async function getMarketFeeClaimStatus({
  transactionHash,
  owner,
  sourceChainId: rawSourceChainId,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  const systemB = isSystemB(env);
  const chain = chainById(systemB ? Number(rawSourceChainId ?? 4663) : 4663);
  if (systemB && (!chain || chain.status === "coming-soon")) return result(400, "invalid", "Provide a supported source chain.");
  const chainName = chain?.name ?? "Robinhood";
  if (typeof transactionHash !== "string" || !HASH_PATTERN.test(transactionHash)
    || typeof owner !== "string" || !ADDRESS_PATTERN.test(owner)) {
    return result(400, "invalid", "Provide a valid Robinhood transaction hash and wallet address.");
  }
  const sourceVault = systemB
    ? (await sourceVaultFor(chain.chainId, { env, fetchImpl }).catch(() => null)) || ""
    : env.ROBINHOOD_MARKET_VAULT_ADDRESS || "";
  const gateway = env.ARITHMOS_MARKET_GATEWAY_ADDRESS || "";
  if (!ADDRESS_PATTERN.test(sourceVault) || !ADDRESS_PATTERN.test(gateway)) {
    return result(503, "not-configured", "Fee-claim settlement is unavailable until both bridge contracts are configured.");
  }
  const sourceRpcUrl = env.ROBINHOOD_RPC_URL || DEFAULT_ROBINHOOD_RPC_URL;
  const srcRpc = (method, params) => (systemB
    ? systemBSourceRpc(fetchImpl, env, chain.chainId, method, params)
    : rpc(fetchImpl, sourceRpcUrl, method, params));
  const destinationRpc = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  try {
    const [sourceChainId, destinationChainId, receipt] = await Promise.all([
      srcRpc("eth_chainId", []),
      rpc(fetchImpl, destinationRpc, "eth_chainId", []),
      srcRpc("eth_getTransactionReceipt", [transactionHash]),
    ]);
    if (String(sourceChainId).toLowerCase() !== (systemB ? `0x${chain.chainId.toString(16)}` : ROBINHOOD_CHAIN_ID)
      || String(destinationChainId).toLowerCase() !== ARITHMOS_CHAIN_ID) {
      return result(503, "unavailable", "A configured RPC returned the wrong chain.");
    }
    if (!receipt) return result(200, "pending-source", `Waiting for the ${chainName} fee-claim receipt.`, { transactionHash });
    if (receipt.status !== "0x1" && receipt.status !== "0x01") {
      return result(200, "failed-source", `The ${chainName} fee claim reverted.`, { transactionHash });
    }
    const log = Array.isArray(receipt.logs) && receipt.logs.find(entry =>
      typeof entry.address === "string"
        && entry.address.toLowerCase() === sourceVault.toLowerCase()
        && Array.isArray(entry.topics)
        && String(entry.topics[0]).toLowerCase() === FEE_CLAIM_EVENT
        && String(entry.topics[3] || "").toLowerCase()
          === `0x${owner.slice(2).toLowerCase().padStart(64, "0")}`,
    );
    if (!log) return result(404, "not-a-fee-claim", "This transaction has no fee claim from the connected wallet.");
    const claimId = String(log.topics[1]);
    const marketId = String(log.topics[2]);
    const processed = await rpc(fetchImpl, destinationRpc, "eth_call", [
      { to: gateway, data: `0x2afd645c${claimId.slice(2)}` },
      "latest",
    ]);
    const eventData = String(log.data);
    if (!/^0x[0-9a-fA-F]{128}$/.test(eventData)) {
      return result(503, "unavailable", `The ${chainName} fee event data is malformed.`);
    }
    const amount = BigInt(`0x${eventData.slice(-64)}`).toString();
    if (BigInt(processed) !== 0n) {
      return result(200, "burned", "The corresponding Arithmos fee reserve has been burned on-chain.", {
        transactionHash,
        claimId,
        marketId,
        amount,
      });
    }
    return result(200, "relaying", `${chainName} paid the fee claim. The Arithmos burn is still pending.`, {
      transactionHash,
      claimId,
      marketId,
      amount,
    });
  } catch {
    return result(503, "unavailable", "Live fee-claim settlement could not be read from both networks.");
  }
}
