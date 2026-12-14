import { rpcRequest } from "./rpc-client.mjs";
import { isSystemB, sourceRpc as systemBSourceRpc, sourceVaultFor } from "./system-b-markets.mjs";
import { chainById } from "./system-b-chains.mjs";
const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;
const ROBINHOOD_CHAIN_ID = "0x1237";
const ARITHMOS_CHAIN_ID = "0x76aaea";
const DEFAULT_ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const MARKET_DEPOSIT_TOPIC = "0x866afd2f361e1057f7978ad06337a3a380b03008791747c553f90c3b45196d41";


async function rpc(fetchImpl, url, method, params) {
  return rpcRequest(fetchImpl, url, method, params, { timeoutMs: 8000, attempts: 3, isValid: payload => "result" in payload });
}

function word(hex, index) {
  const start = 2 + index * 64;
  const result = hex.slice(start, start + 64);
  if (!/^[0-9a-fA-F]{64}$/.test(result)) throw new Error("Deposit event data is invalid.");
  return result;
}

function readBoolean(hex) {
  return BigInt(hex.startsWith("0x") ? hex : `0x${hex}`) !== 0n;
}

function addressFromWord(value) {
  return `0x${value.slice(-40)}`;
}

function result(statusCode, status, message, extra = {}) {
  return { statusCode, payload: { status, message, ...extra } };
}

export async function getMarketDepositStatus({
  transactionHash,
  owner,
  sourceChainId: rawSourceChainId,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  const systemB = isSystemB(env);
  const chain = systemB ? chainById(Number(rawSourceChainId ?? 4663)) : chainById(4663);
  const chainName = chain?.name ?? "Robinhood";
  if (systemB && (!chain || chain.status === "coming-soon")) return result(400, "invalid", "Provide a supported source chain.");
  if (typeof transactionHash !== "string" || !HASH_PATTERN.test(transactionHash)) {
    return result(400, "invalid", `Provide a valid ${chainName} transaction hash.`);
  }
  if (typeof owner !== "string" || !ADDRESS_PATTERN.test(owner)) {
    return result(400, "invalid", "Provide a valid connected wallet address.");
  }
  const sourceVault = systemB
    ? (await sourceVaultFor(chain.chainId, { env, fetchImpl }).catch(() => null)) || ""
    : env.ROBINHOOD_MARKET_VAULT_ADDRESS || "";
  const userVaultFactory = env.ARITHMOS_USER_VAULT_FACTORY_ADDRESS || "";
  const gateway = env.ARITHMOS_MARKET_GATEWAY_ADDRESS || "";
  if (![sourceVault, userVaultFactory, gateway].every(value => ADDRESS_PATTERN.test(value))) {
    return result(503, "not-configured", "Deposit status is unavailable until both bridge contracts are configured.");
  }
  const sourceRpcUrl = env.ROBINHOOD_RPC_URL || DEFAULT_ROBINHOOD_RPC_URL;
  const destinationRpc = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  const srcRpc = (method, params) => (systemB
    ? systemBSourceRpc(fetchImpl, env, chain.chainId, method, params)
    : rpc(fetchImpl, sourceRpcUrl, method, params));
  const expectedSourceChainId = `0x${chain.chainId.toString(16)}`;
  try {
    const [sourceChainId, destinationChainId, receipt] = await Promise.all([
      srcRpc("eth_chainId", []),
      rpc(fetchImpl, destinationRpc, "eth_chainId", []),
      srcRpc("eth_getTransactionReceipt", [transactionHash]),
    ]);
    if (String(sourceChainId).toLowerCase() !== (systemB ? expectedSourceChainId : ROBINHOOD_CHAIN_ID)
      || String(destinationChainId).toLowerCase() !== ARITHMOS_CHAIN_ID) {
      return result(503, "unavailable", "A configured RPC returned the wrong chain.");
    }
    if (!receipt) return result(200, "pending-source", `Waiting for the ${chainName} transaction receipt.`);
    if (receipt.status !== "0x1" && receipt.status !== "0x01") {
      return result(200, "failed-source", `The ${chainName} transaction reverted.`, { transactionHash });
    }
    const log = Array.isArray(receipt.logs) && receipt.logs.find(entry =>
      typeof entry.address === "string"
        && entry.address.toLowerCase() === sourceVault.toLowerCase()
        && Array.isArray(entry.topics)
        && String(entry.topics[0]).toLowerCase() === MARKET_DEPOSIT_TOPIC
        && String(entry.topics[3] || "").toLowerCase()
          === `0x${owner.slice(2).toLowerCase().padStart(64, "0")}`,
    );
    if (!log) return result(404, "not-a-market-deposit", "This transaction contains no deposit from the connected wallet.");

    const depositId = String(log.topics[1]);
    const data = String(log.data);
    const destinationVault = addressFromWord(word(data, 0));
    const amount = BigInt(`0x${word(data, 1)}`).toString();
    const purpose = Number(BigInt(`0x${word(data, 2)}`));
    const depositDestinationChainId = BigInt(`0x${word(data, 3)}`).toString();
    if (purpose !== 1 && purpose !== 2) {
      return result(422, "invalid-deposit", "The deposit purpose is not supported.");
    }
    const ownerWord = owner.slice(2).toLowerCase().padStart(64, "0");
    const [registeredVault, depositRecord, processed, cancelled] = await Promise.all([
      rpc(fetchImpl, destinationRpc, "eth_call", [
        { to: userVaultFactory, data: `0x0709df45${ownerWord}` },
        "latest",
      ]),
      srcRpc("eth_call", [
        { to: sourceVault, data: `0x3d4dff7b${depositId.slice(2)}` },
        "latest",
      ]),
      rpc(fetchImpl, destinationRpc, "eth_call", [
        { to: gateway, data: `0x40c5faf0${depositId.slice(2)}` },
        "latest",
      ]),
      rpc(fetchImpl, destinationRpc, "eth_call", [
        { to: gateway, data: `0xd1d0847d${depositId.slice(2)}` },
        "latest",
      ]),
    ]);
    const actualVault = addressFromWord(`0x${String(registeredVault).replace(/^0x/, "").padStart(64, "0")}`);
    if (actualVault.toLowerCase() !== destinationVault.toLowerCase()) {
      return result(422, "invalid-destination", "This deposit targets a different Arithmos Ledger.", {
        transactionHash,
        depositId,
      });
    }
    const record = String(depositRecord);
    const refunded = readBoolean(word(record, 7));
    if (refunded) {
      return result(200, "refunded", `The ${chainName} deposit was refunded.`, {
        transactionHash,
        depositId,
        amount,
        purpose,
        destinationVault,
      });
    }
    if (readBoolean(String(processed))) {
      let backingPosition;
      if (purpose === 2 && ADDRESS_PATTERN.test(env.ARITHMOS_BACKING_VAULT_ADDRESS || "")) {
        const positionResult = await rpc(fetchImpl, destinationRpc, "eth_call", [
          { to: env.ARITHMOS_BACKING_VAULT_ADDRESS, data: `0x514ea4bf${depositId.slice(2)}` },
          "latest",
        ]);
        const position = String(positionResult);
        const positionOwner = addressFromWord(word(position, 1));
        const positionVault = addressFromWord(word(position, 2));
        const positionAmount = BigInt(`0x${word(position, 3)}`).toString();
        const unlockAt = BigInt(`0x${word(position, 4)}`).toString();
        if (positionOwner.toLowerCase() !== owner.toLowerCase()
          || positionVault.toLowerCase() !== destinationVault.toLowerCase()) {
          return result(422, "invalid-backing-position", "The Arithmos backing position does not belong to this Ledger.", {
            transactionHash,
            depositId,
          });
        }
        backingPosition = { positionId: depositId, amount: positionAmount, unlockAt };
      }
      return result(200, "credited", "The matching Arithmos deposit is confirmed on-chain.", {
        transactionHash,
        depositId,
        marketId: String(log.topics[2]),
        amount,
        purpose,
        destinationVault,
        ...(backingPosition ? { backingPosition } : {}),
      });
    }
    if (readBoolean(String(cancelled))) {
      return result(200, "cancelled", "The matching deposit was cancelled on Arithmos.", {
        transactionHash,
        depositId,
        amount,
        purpose,
        destinationVault,
      });
    }
    if (depositDestinationChainId !== "7777002") {
      return result(422, "invalid-deposit", "The deposit targets an unexpected destination chain.", {
        transactionHash,
        depositId,
      });
    }
    return result(200, "relaying", `${chainName} confirmed the deposit. The relayer is waiting to credit Arithmos.`, {
      transactionHash,
      depositId,
      amount,
      purpose,
      destinationVault,
    });
  } catch {
    return result(503, "unavailable", "Live deposit status could not be read from both networks.");
  }
}
