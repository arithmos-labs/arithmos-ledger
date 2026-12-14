import { encodeFunctionData, toEventSelector } from "viem";
import type { FactoryCandidate } from "../pages/bridge-factory-data";

export type MarketRegistrationProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export type MarketRegistrationResult = {
  status: "confirmed" | "pending";
  transactionHash: string;
  blockNumber?: string;
  marketId?: string;
};

type RegistrationAttestations = {
  status: string;
  signatures: string[];
  nonce: string;
  deadline: string;
};

const ROBINHOOD_CHAIN_ID = "0x1237";
const REGISTRATION_EVENT = toEventSelector("MarketRegistered(bytes32,address,address,uint8,bytes32)");

async function ensureRobinhood(provider: MarketRegistrationProvider) {
  const chainId = String(await provider.request({ method: "eth_chainId" })).toLowerCase();
  if (chainId === ROBINHOOD_CHAIN_ID) return;
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: ROBINHOOD_CHAIN_ID }],
    });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code === 4902) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: ROBINHOOD_CHAIN_ID,
          chainName: "Robinhood Chain",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"],
          blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
        }],
      });
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ROBINHOOD_CHAIN_ID }],
      });
    } else {
      throw new Error("Switch the connected wallet to Robinhood Chain to register this market.");
    }
  }
  if (String(await provider.request({ method: "eth_chainId" })).toLowerCase() !== ROBINHOOD_CHAIN_ID) {
    throw new Error("The connected wallet did not switch to Robinhood Chain.");
  }
}

async function waitForReceipt(provider: MarketRegistrationProvider, sourceVault: string, hash: string) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const receipt = await provider.request({
      method: "eth_getTransactionReceipt",
      params: [hash],
    }) as { status?: string; blockNumber?: string; logs?: Array<{ address?: string; topics?: string[] }> } | null;
    if (receipt) {
      if (receipt.status !== "0x1" && receipt.status !== "0x01") {
        throw new Error("Robinhood reverted the market-registration transaction.");
      }
      const event = receipt.logs?.find(log =>
        log.address?.toLowerCase() === sourceVault.toLowerCase()
          && log.topics?.[0]?.toLowerCase() === REGISTRATION_EVENT.toLowerCase(),
      );
      if (!event || !event.topics?.[1]) throw new Error("The transaction succeeded without a MarketRegistered event.");
      return { status: "confirmed" as const, transactionHash: hash, blockNumber: receipt.blockNumber, marketId: event.topics[1] };
    }
    await new Promise(resolve => setTimeout(resolve, 2_000));
  }
  return { status: "pending" as const, transactionHash: hash };
}

export async function registerPonsMarket({
  provider,
  account,
  sourceVault,
  candidate,
}: {
  provider: MarketRegistrationProvider;
  account: string;
  sourceVault: string;
  candidate: FactoryCandidate;
}): Promise<MarketRegistrationResult> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(account) || !/^0x[a-fA-F0-9]{40}$/.test(sourceVault)) {
    throw new Error("A valid wallet and Robinhood market vault are required.");
  }
  await ensureRobinhood(provider);
  const accounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(accounts) || !accounts.some(value =>
    typeof value === "string" && value.toLowerCase() === account.toLowerCase()
  )) throw new Error("The connected wallet changed. Reconnect the intended market creator wallet.");

  if (candidate.wrapper && !candidate.wrapper.deployed) {
    // Attestors only accept a wrapper that the factory has already created for the allowlisted underlying.
    const createData = encodeFunctionData({
      abi: [{ type: "function", name: "createWrapper", stateMutability: "nonpayable", inputs: [{ name: "underlying", type: "address" }], outputs: [{ name: "wrapper", type: "address" }] }],
      functionName: "createWrapper",
      args: [candidate.wrapper.underlying as `0x${string}`],
    });
    const createHash = await provider.request({
      method: "eth_sendTransaction",
      params: [{ from: account, to: candidate.wrapper.factory, data: createData }],
    });
    if (typeof createHash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(createHash)) {
      throw new Error("The wallet did not return a valid wrapper-creation transaction hash.");
    }
    const createDeadline = Date.now() + 120_000;
    let created = false;
    while (Date.now() < createDeadline) {
      const receipt = await provider.request({ method: "eth_getTransactionReceipt", params: [createHash] }) as { status?: string } | null;
      if (receipt) {
        if (receipt.status !== "0x1" && receipt.status !== "0x01") throw new Error("Robinhood reverted the wrapper-creation transaction.");
        created = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }
    if (!created) throw new Error("The wrapper-creation transaction is still pending. Try registering again once it confirms.");
  }

  const requestDeadline = Math.floor(Date.now() / 1000) + 240;
  const response = await fetch("/market-api/market-registration-attestations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: candidate.address,
      creator: account,
      listingHash: candidate.listingHash,
      deadline: requestDeadline,
    }),
    cache: "no-store",
  });
  const attestations = await response.json() as RegistrationAttestations & { error?: string };
  if (!response.ok || attestations.status !== "attested" || !Array.isArray(attestations.signatures) || attestations.signatures.length < 2) {
    throw new Error(attestations.error || "The independent market-registration attestations are unavailable.");
  }
  const version = candidate.registrationVersion ?? Number(candidate.protocol.slice(1));
  if (!Number.isInteger(version) || version < 1 || version > 3) {
    throw new Error("This market candidate has no valid registration version.");
  }
  const data = encodeFunctionData({
    abi: [{
      type: "function",
      name: "registerMarket",
      stateMutability: "nonpayable",
      inputs: [
        { name: "token", type: "address" },
        { name: "ponsVersion", type: "uint8" },
        { name: "listingHash", type: "bytes32" },
        { name: "deadline", type: "uint256" },
        { name: "signatures", type: "bytes[]" },
      ],
      outputs: [{ name: "marketId", type: "bytes32" }],
    }],
    functionName: "registerMarket",
    args: [candidate.address as `0x${string}`, version, candidate.listingHash, BigInt(attestations.deadline), attestations.signatures as `0x${string}`[]],
  });
  const hash = await provider.request({
    method: "eth_sendTransaction",
    params: [{ from: account, to: sourceVault, data }],
  });
  if (typeof hash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(hash)) {
    throw new Error("Wallet did not return a valid Robinhood transaction hash.");
  }
  return await waitForReceipt(provider, sourceVault, hash);
}
