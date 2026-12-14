import { rpcRequest } from "./rpc-client.mjs";
const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;
const ARITHMOS_CHAIN_ID = "0x76aaea";
const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const POSITION_CREATED_TOPIC = "0xb2d05dc912fd1af56f780da922a8f812e59048e326e9cf2b13cb70f6c1388cf2";
const LOG_CHUNK_SIZE = 2_000;
const MAX_SCAN_BLOCKS = 500_000;
const MAX_LOGS = 2_000;

async function rpc(fetchImpl, url, method, params) {
  return rpcRequest(fetchImpl, url, method, params, { timeoutMs: 8000, attempts: 3, isValid: payload => "result" in payload });
}

function word(hex, index) {
  const start = 2 + index * 64;
  const result = hex.slice(start, start + 64);
  if (!/^[0-9a-fA-F]{64}$/.test(result)) throw new Error("Backing event data is invalid.");
  return result;
}

function addressWord(address) {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function decodeAddress(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/i.test(value)) return null;
  return `0x${value.slice(-40)}`;
}

function result(statusCode, status, message, positions = []) {
  return { statusCode, payload: { status, message, positions } };
}

export async function getMarketBackingPositions({
  owner,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  if (typeof owner !== "string" || !ADDRESS_PATTERN.test(owner)) {
    return result(400, "invalid", "Provide a valid connected wallet address.");
  }
  const backingVault = env.ARITHMOS_BACKING_VAULT_ADDRESS || "";
  const userVaultFactory = env.ARITHMOS_USER_VAULT_FACTORY_ADDRESS || "";
  const marketTokenFactory = env.ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS || "";
  const startBlockText = env.ARITHMOS_BACKING_VAULT_START_BLOCK || "";
  if (![backingVault, userVaultFactory, marketTokenFactory].every(value => ADDRESS_PATTERN.test(value))
      || !/^\d+$/.test(startBlockText)) {
    return result(503, "not-configured", "Backing positions are unavailable until the Arithmos contracts and start block are configured.");
  }
  const startBlock = Number(startBlockText);
  if (!Number.isSafeInteger(startBlock) || startBlock < 0) {
    return result(503, "not-configured", "Backing position scan start block is invalid.");
  }
  const rpcUrl = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  try {
    const [chainId, latestText, registeredVault] = await Promise.all([
      rpc(fetchImpl, rpcUrl, "eth_chainId", []),
      rpc(fetchImpl, rpcUrl, "eth_blockNumber", []),
      rpc(fetchImpl, rpcUrl, "eth_call", [
        { to: userVaultFactory, data: `0x0709df45${addressWord(owner)}` },
        "latest",
      ]),
    ]);
    if (String(chainId).toLowerCase() !== ARITHMOS_CHAIN_ID) {
      return result(503, "wrong-chain", "The configured RPC is not Arithmos.");
    }
    const userVault = decodeAddress(registeredVault);
    if (!userVault || /^0x0{40}$/i.test(userVault)) return result(200, "no-user-ledger", "Create a Ledger to view backing positions.");
    const latestBlock = Number(BigInt(latestText));
    if (latestBlock < startBlock) return result(503, "invalid-range", "Backing vault start block is above the current block.");
    if (latestBlock - startBlock + 1 > MAX_SCAN_BLOCKS) {
      return result(503, "indexer-required", "Backing history exceeds the live RPC scan limit; a persistent indexer is required.");
    }
    const ownerTopic = `0x${addressWord(owner)}`;
    const logs = [];
    for (let fromBlock = startBlock; fromBlock <= latestBlock; fromBlock += LOG_CHUNK_SIZE) {
      const toBlock = Math.min(fromBlock + LOG_CHUNK_SIZE - 1, latestBlock);
      const page = await rpc(fetchImpl, rpcUrl, "eth_getLogs", [{
        address: backingVault,
        fromBlock: `0x${fromBlock.toString(16)}`,
        toBlock: `0x${toBlock.toString(16)}`,
        topics: [POSITION_CREATED_TOPIC, null, null, ownerTopic],
      }]);
      if (!Array.isArray(page) || page.some(entry => !entry || !Array.isArray(entry.topics))) {
        throw new Error("Backing event response is invalid.");
      }
      logs.push(...page);
      if (logs.length > MAX_LOGS) return result(503, "indexer-required", "This wallet has more backing events than the live RPC scan limit.");
    }
    const positions = [];
    const ids = [...new Map(logs.map(log => [String(log.topics[1]).toLowerCase(), log])).values()];
    for (const log of ids) {
      const positionId = String(log.topics[1]);
      if (!HASH_PATTERN.test(positionId)) continue;
      const marketId = String(log.topics[2]);
      const raw = await rpc(fetchImpl, rpcUrl, "eth_call", [
        { to: backingVault, data: `0x514ea4bf${positionId.slice(2)}` },
        "latest",
      ]);
      const actualMarketId = `0x${word(raw, 0)}`;
      const positionOwner = decodeAddress(`0x${word(raw, 1)}`);
      const positionVault = decodeAddress(`0x${word(raw, 2)}`);
      const amount = BigInt(`0x${word(raw, 3)}`);
      const unlockAt = BigInt(`0x${word(raw, 4)}`).toString();
      if (
        actualMarketId.toLowerCase() !== marketId.toLowerCase()
          || positionOwner?.toLowerCase() !== owner.toLowerCase()
          || positionVault?.toLowerCase() !== userVault.toLowerCase()
          || amount === 0n
      ) continue;
      const marketTokenData = `0xeeda379a${marketId.slice(2)}`;
      const marketToken = decodeAddress(await rpc(fetchImpl, rpcUrl, "eth_call", [
        { to: marketTokenFactory, data: marketTokenData },
        "latest",
      ]));
      if (!marketToken || /^0x0{40}$/i.test(marketToken)) continue;
      positions.push({
        positionId,
        marketId,
        marketToken,
        userVault,
        owner,
        amount: amount.toString(),
        unlockAt,
      });
    }
    return result(200, positions.length ? "ok" : "empty", "Backing positions read from confirmed Arithmos contracts.", positions);
  } catch {
    return result(503, "unavailable", "Live backing positions could not be read from Arithmos.");
  }
}
