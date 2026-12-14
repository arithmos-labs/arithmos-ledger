import {
  decodeFunctionResult,
  encodeFunctionData,
  type Abi,
} from "viem";
import {
  completeLedgerActionAuthorization,
  signLedgerAction,
  type SignedLedgerAction,
  type UserLedgerWalletProvider,
} from "./user-ledger-client";

const USER_VAULT_ABI = [
  {
    type: "function",
    name: "actionNonce",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "transferActionHash",
    stateMutability: "view",
    inputs: [
      { name: "token", type: "address" },
      { name: "recipientVault", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "unshieldActionHash",
    stateMutability: "view",
    inputs: [
      { name: "token", type: "address" },
      { name: "sourceRecipient", type: "address" },
      { name: "grossAmount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const satisfies Abi;

const BACKING_VAULT_ABI = [
  {
    type: "function",
    name: "actionNonces",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "exitActionHash",
    stateMutability: "view",
    inputs: [
      { name: "positionId", type: "bytes32" },
      { name: "amount", type: "uint256" },
      { name: "sourceRecipient", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const satisfies Abi;

export type AuthorizedMarketAction = "transfer" | "unshield" | "backing-exit";

export class MarketActionSubmissionUncertainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketActionSubmissionUncertainError";
  }
}

async function contractRead<T extends string>(
  provider: UserLedgerWalletProvider,
  contract: string,
  abi: Abi,
  functionName: T,
  args: readonly unknown[],
) {
  const data = encodeFunctionData({ abi, functionName, args } as never);
  const result = await provider.request({
    method: "eth_call",
    params: [{ to: contract, data }, "latest"],
  });
  if (typeof result !== "string") throw new Error("The wallet returned an invalid contract response.");
  return result;
}

function positiveAmount(value: string, decimals: number) {
  const normalized = value.trim();
  const match = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/.exec(normalized);
  if (!match) throw new Error("Enter a valid token amount.");
  const [whole, fraction = ""] = normalized.split(".");
  if (fraction.length > decimals) throw new Error(`Use no more than ${decimals} decimal places.`);
  const amount = BigInt(whole) * 10n ** BigInt(decimals)
    + BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (amount <= 0n) throw new Error("Amount must be greater than zero.");
  return amount;
}

export type LedgerRecipient = { ledger: string; owner?: string; via: "ledger" | "wallet" };

/** Accepts a registered Ledger address or a wallet that owns one; rejects anything else. */
export async function resolveLedgerRecipient(address: string): Promise<LedgerRecipient> {
  const response = await fetch(`/market-api/ledger-recipient?${new URLSearchParams({ address: address.trim() })}`, { cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as { status?: string; ledger?: string; owner?: string; via?: "ledger" | "wallet"; error?: string };
  if (!response.ok || payload.status !== "ledger" || !payload.ledger || !payload.via) {
    throw new Error(payload.error || "This address is not an Arithmos Ledger or a wallet with one.");
  }
  return { ledger: payload.ledger, owner: payload.owner, via: payload.via };
}

type MarketActionRequest = {
  action: AuthorizedMarketAction;
  provider: UserLedgerWalletProvider;
  account: string;
  userVault: string;
  actionVerifier: string;
  backingVault: string;
  token?: string;
  amountText: string;
  decimals: number;
  recipientOwner?: string;
  positionId?: string;
};

export type PreparedMarketAction = {
  actionHash: string;
  actionPayload: Record<string, string>;
  deadline: number;
};

/// The relay accepts deadlines up to five minutes ahead; offline signing
/// uses most of that window, ordinary signing keeps the short default.
export const DEFAULT_ACTION_DEADLINE_SECONDS = 90;
export const OFFLINE_ACTION_DEADLINE_SECONDS = 280;

export async function submitAuthorizedMarketAction(request: MarketActionRequest & { password: string }) {
  const prepared = await prepareAuthorizedMarketAction(request);
  const signed = await signLedgerAction(request.account, request.password, prepared.actionHash);
  return completeAuthorizedMarketAction({
    prepared,
    signed,
    provider: request.provider,
    account: request.account,
    actionVerifier: request.actionVerifier,
  });
}

/// Online: reads the vault nonce and the exact action hash to sign.
export async function prepareAuthorizedMarketAction({
  action,
  provider,
  account,
  userVault,
  backingVault,
  token,
  amountText,
  decimals,
  recipientOwner,
  positionId,
  deadlineSeconds = DEFAULT_ACTION_DEADLINE_SECONDS,
}: MarketActionRequest & { deadlineSeconds?: number }): Promise<PreparedMarketAction> {
  if (String(await provider.request({ method: "eth_chainId" })).toLowerCase() !== "0x76aaea") {
    throw new Error("Switch your wallet to Arithmos before continuing.");
  }
  const amount = positiveAmount(amountText, decimals);
  const deadline = Math.floor(Date.now() / 1000) + deadlineSeconds;
  let actionHash: string;
  let destinationVault: string | undefined;
  let actionPayload: Record<string, string>;

  if (action === "backing-exit") {
    if (!positionId || !/^0x[0-9a-fA-F]{64}$/.test(positionId)) throw new Error("Select a verified backing position.");
    const nonceRaw = await contractRead(provider, backingVault, BACKING_VAULT_ABI, "actionNonces", [account]);
    const nonce = decodeFunctionResult({ abi: BACKING_VAULT_ABI, functionName: "actionNonces", data: nonceRaw as `0x${string}` });
    const hashRaw = await contractRead(provider, backingVault, BACKING_VAULT_ABI, "exitActionHash", [
      positionId,
      amount,
      account,
      nonce,
      BigInt(deadline),
    ]);
    actionHash = decodeFunctionResult({ abi: BACKING_VAULT_ABI, functionName: "exitActionHash", data: hashRaw as `0x${string}` });
    actionPayload = {
      action,
      account,
      vault: userVault,
      positionId,
      sourceRecipient: account,
      amount: amount.toString(),
      deadline: String(deadline),
    };
  } else {
    if (!token || !/^0x[0-9a-fA-F]{40}$/.test(token)) throw new Error("Select a verified Arithmos market token.");
    const nonceRaw = await contractRead(provider, userVault, USER_VAULT_ABI, "actionNonce", []);
    const nonce = decodeFunctionResult({ abi: USER_VAULT_ABI, functionName: "actionNonce", data: nonceRaw as `0x${string}` });
    if (action === "transfer") {
      if (!recipientOwner || !/^0x[0-9a-fA-F]{40}$/.test(recipientOwner.trim())) {
        throw new Error("Enter the recipient's Ledger address.");
      }
      destinationVault = (await resolveLedgerRecipient(recipientOwner)).ledger;
      if (destinationVault.toLowerCase() === userVault.toLowerCase()) {
        throw new Error("This is your own Ledger. Enter another Ledger address.");
      }
      const hashRaw = await contractRead(provider, userVault, USER_VAULT_ABI, "transferActionHash", [
        token,
        destinationVault,
        amount,
        nonce,
        BigInt(deadline),
      ]);
      actionHash = decodeFunctionResult({ abi: USER_VAULT_ABI, functionName: "transferActionHash", data: hashRaw as `0x${string}` });
      actionPayload = {
        action,
        account,
        vault: userVault,
        token,
        recipientVault: destinationVault,
        amount: amount.toString(),
        deadline: String(deadline),
      };
    } else {
      const hashRaw = await contractRead(provider, userVault, USER_VAULT_ABI, "unshieldActionHash", [
        token,
        account,
        amount,
        nonce,
        BigInt(deadline),
      ]);
      actionHash = decodeFunctionResult({ abi: USER_VAULT_ABI, functionName: "unshieldActionHash", data: hashRaw as `0x${string}` });
      actionPayload = {
        action,
        account,
        vault: userVault,
        token,
        sourceRecipient: account,
        amount: amount.toString(),
        deadline: String(deadline),
      };
    }
  }

  return { actionHash, actionPayload, deadline };
}

/// Online: wallet signature, action-auth permit and relay submission.
export async function completeAuthorizedMarketAction({
  prepared,
  signed,
  provider,
  account,
  actionVerifier,
}: {
  prepared: PreparedMarketAction;
  signed: SignedLedgerAction;
  provider: UserLedgerWalletProvider;
  account: string;
  actionVerifier: string;
}) {
  const { actionHash, actionPayload, deadline } = prepared;
  if (signed.actionHash.toLowerCase() !== actionHash.toLowerCase()) {
    throw new Error("The signed action does not match this request. Start again.");
  }
  if (deadline <= Math.floor(Date.now() / 1000) + 5) {
    throw new Error("This authorization expired before it was sent. No transaction was sent; start again.");
  }
  const authorization = await completeLedgerActionAuthorization({
    account,
    provider,
    verifierAddress: actionVerifier,
    signed,
  });
  let response: Response;
  try {
    response = await fetch("/market-api/user-action", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ ...actionPayload, authorization }),
      cache: "no-store",
    });
  } catch {
    throw new MarketActionSubmissionUncertainError(
      "The relay connection ended before confirmation. The request may still be processing—do not authorize it again until you check for a pending Unshield.",
    );
  }
  let result: {
    status?: string;
    transactionHash?: string;
    blockNumber?: number;
    action?: AuthorizedMarketAction;
    error?: string;
  };
  try {
    result = await response.json() as typeof result;
  } catch {
    if (response.ok || response.status >= 500) {
      throw new MarketActionSubmissionUncertainError(
        "The relay response could not be read. The request may still be processing—check for a pending action before trying again.",
      );
    }
    throw new Error("The relay rejected the request without a readable response. No transaction was confirmed.");
  }
  if (!response.ok) {
    const message = result.error || "The relayer did not confirm the UserVault transaction.";
    if (response.status === 409 || response.status >= 500) {
      throw new MarketActionSubmissionUncertainError(
        `${message} Check for a pending action before authorizing again.`,
      );
    }
    throw new Error(message);
  }
  if (typeof result.transactionHash !== "string") {
    throw new MarketActionSubmissionUncertainError(
      "The relay did not return a transaction hash. Check for a pending action before authorizing again.",
    );
  }
  if (!result.action || !["transfer", "unshield", "backing-exit"].includes(result.action)) {
    throw new MarketActionSubmissionUncertainError(
      "The relay returned an incomplete result. Check the transaction before authorizing again.",
    );
  }
  if (typeof result.blockNumber !== "number" || !Number.isSafeInteger(result.blockNumber) || result.blockNumber < 0) {
    throw new MarketActionSubmissionUncertainError(
      "The transaction response is incomplete. Check the transaction before authorizing again.",
    );
  }
  return {
    transactionHash: result.transactionHash,
    blockNumber: result.blockNumber,
    action: result.action,
  };
}
