import { encodeFunctionData } from "viem";

export type MarketDepositProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export type MarketDepositStep = {
  step: "wrap-approve" | "wrap" | "approve" | "deposit" | "unwrap";
  hash: string;
  status: "submitted" | "confirmed" | "failed" | "pending";
  blockNumber?: number;
};

const ROBINHOOD_CHAIN_ID = 4_663;
const ROBINHOOD_CHAIN_HEX = "0x1237";
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const SOURCE_DEPOSIT_TOPIC = "0x866afd2f361e1057f7978ad06337a3a380b03008791747c553f90c3b45196d41";

/// How the market's 18-decimal source token is funded before Shield/Add backing.
/// - wrapper: an allowlisted token with fewer than 18 decimals, wrapped by ArithmosDecimalWrapper.
/// - native-eth: native Robinhood ETH, wrapped into the WETH market token with WETH.deposit().
export type MarketDepositFunding =
  | { kind: "wrapper"; wrapper: string; underlying: string; underlyingDecimals: number; scale: bigint }
  | { kind: "native-eth"; weth: string };

const STEP_LABELS: Record<MarketDepositStep["step"], string> = {
  "wrap-approve": "Wrapper approval",
  wrap: "Wrap",
  approve: "Token approval",
  deposit: "Deposit",
  unwrap: "Unwrap",
};

const wrapperAbi = [
  { type: "function", name: "wrap", stateMutability: "nonpayable", inputs: [{ name: "underlyingAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "unwrap", stateMutability: "nonpayable", inputs: [{ name: "wrappedAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
] as const;
const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
] as const;

function addressWord(address: string) {
  if (!ADDRESS_PATTERN.test(address)) throw new Error("A contract address is invalid.");
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function uintWord(value: bigint) {
  if (value < 0n) throw new Error("Transaction amounts cannot be negative.");
  return value.toString(16).padStart(64, "0");
}

function parseAmount(value: string, decimals: number) {
  const normalized = value.trim();
  const match = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/.exec(normalized);
  if (!match) throw new Error("Enter a valid token amount.");
  const [wholePart, fractionPart = ""] = normalized.split(".");
  if (fractionPart.length > decimals) throw new Error(`Use no more than ${decimals} decimal places.`);
  const amount = BigInt(wholePart) * 10n ** BigInt(decimals)
    + BigInt((fractionPart + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (amount <= 0n) throw new Error("Amount must be greater than zero.");
  return amount;
}

function decodeHexInteger(value: unknown) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new Error("The wallet returned an invalid on-chain value.");
  }
  return BigInt(value);
}

async function sendWalletTransaction(
  provider: MarketDepositProvider,
  account: string,
  contract: string,
  data: string,
  step: MarketDepositStep["step"],
  onUpdate: (transaction: MarketDepositStep) => void,
  value = 0n,
) {
  const result = await provider.request({
    method: "eth_sendTransaction",
    params: [{ from: account, to: contract, data, value: `0x${value.toString(16)}` }],
  });
  if (typeof result !== "string" || !HASH_PATTERN.test(result)) {
    throw new Error("The wallet did not return a valid transaction hash.");
  }
  const transaction: MarketDepositStep = { step, hash: result, status: "submitted" };
  onUpdate(transaction);
  return transaction;
}

async function waitForReceipt(
  provider: MarketDepositProvider,
  transaction: MarketDepositStep,
  onUpdate: (transaction: MarketDepositStep) => void,
) {
  const endAt = Date.now() + 120_000;
  while (Date.now() < endAt) {
    const receipt = await provider.request({
      method: "eth_getTransactionReceipt",
      params: [transaction.hash],
    }) as { status?: unknown; blockNumber?: unknown; logs?: unknown[] } | null;
    if (receipt) {
      const success = receipt.status === "0x1" || receipt.status === "0x01";
      const updated: MarketDepositStep = {
        ...transaction,
        status: success ? "confirmed" : "failed",
        ...(typeof receipt.blockNumber === "string"
          ? { blockNumber: Number.parseInt(receipt.blockNumber, 16) }
          : {}),
      };
      onUpdate(updated);
      if (!success) throw new Error(`${STEP_LABELS[transaction.step]} transaction reverted.`);
      return receipt;
    }
    await new Promise(resolve => window.setTimeout(resolve, 2_000));
  }
  onUpdate({ ...transaction, status: "pending" });
  return null;
}

async function readErc20(provider: MarketDepositProvider, token: string, data: string) {
  return decodeHexInteger(await provider.request({ method: "eth_call", params: [{ to: token, data }, "latest"] }));
}

/// Unwraps a wrapper market token back to its underlying (whole underlying units only; dust stays
/// wrapped), or native-ETH funding's WETH back to ETH. `amount` is in 18-decimal market units.
export async function submitMarketUnwrap({
  provider,
  account,
  funding,
  amount,
  onUpdate,
}: {
  provider: MarketDepositProvider;
  account: string;
  funding: MarketDepositFunding;
  amount: bigint;
  onUpdate: (transaction: MarketDepositStep) => void;
}) {
  const chain = decodeHexInteger(await provider.request({ method: "eth_chainId" }));
  if (chain !== BigInt(ROBINHOOD_CHAIN_ID)) throw new Error("Switch your connected wallet to Robinhood Chain, then try again.");
  if (funding.kind === "wrapper" && amount < funding.scale) throw new Error("The wrapped balance is smaller than one underlying unit.");
  if (amount <= 0n) throw new Error("There is nothing to unwrap.");
  const transaction = funding.kind === "wrapper"
    ? await sendWalletTransaction(provider, account, funding.wrapper,
      encodeFunctionData({ abi: wrapperAbi, functionName: "unwrap", args: [amount] }), "unwrap", onUpdate)
    : await sendWalletTransaction(provider, account, funding.weth,
      encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }), "unwrap", onUpdate);
  const receipt = await waitForReceipt(provider, transaction, onUpdate);
  return { status: receipt ? "confirmed" as const : "pending" as const, transaction };
}

export async function submitMarketDeposit({
  provider,
  account,
  sourceVault,
  userVault,
  sourceToken,
  amountText,
  decimals,
  purpose,
  onUpdate,
  funding,
}: {
  provider: MarketDepositProvider;
  account: string;
  sourceVault: string;
  userVault: string;
  sourceToken: string;
  amountText: string;
  decimals: number;
  purpose: 1 | 2;
  onUpdate: (transaction: MarketDepositStep) => void;
  funding?: MarketDepositFunding;
}) {
  const chain = decodeHexInteger(await provider.request({ method: "eth_chainId" }));
  if (chain !== BigInt(ROBINHOOD_CHAIN_ID)) {
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ROBINHOOD_CHAIN_HEX }],
      });
    } catch {
      throw new Error("Switch your connected wallet to Robinhood Chain, then try again.");
    }
    if (decodeHexInteger(await provider.request({ method: "eth_chainId" })) !== BigInt(ROBINHOOD_CHAIN_ID)) {
      throw new Error("Your wallet did not switch to Robinhood Chain.");
    }
  }
  const accounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(accounts) || !accounts.some(value =>
    typeof value === "string" && value.toLowerCase() === account.toLowerCase()
  )) throw new Error("The connected wallet changed. Reconnect the intended Robinhood wallet.");

  // Wrapper markets take input in underlying units (e.g. 6 decimals) and deposit the scaled 18-decimal amount.
  const amount = funding?.kind === "wrapper"
    ? parseAmount(amountText, funding.underlyingDecimals) * funding.scale
    : parseAmount(amountText, decimals);
  const transactions: MarketDepositStep[] = [];
  if (funding) {
    const expected = funding.kind === "wrapper" ? funding.wrapper : funding.weth;
    if (expected.toLowerCase() !== sourceToken.toLowerCase()) throw new Error("The funding token does not match this market.");
    // Only wrap the shortfall, so a retry after a failed deposit does not wrap twice.
    const held = await readErc20(provider, sourceToken, `0x70a08231${addressWord(account)}`);
    const shortfall = amount > held ? amount - held : 0n;
    if (shortfall > 0n && funding.kind === "wrapper") {
      const underlyingAmount = (shortfall + funding.scale - 1n) / funding.scale;
      const underlyingAllowance = await readErc20(
        provider,
        funding.underlying,
        `0xdd62ed3e${addressWord(account)}${addressWord(funding.wrapper)}`,
      );
      if (underlyingAllowance < underlyingAmount) {
        const approval = await sendWalletTransaction(
          provider,
          account,
          funding.underlying,
          `0x095ea7b3${addressWord(funding.wrapper)}${uintWord(underlyingAmount)}`,
          "wrap-approve",
          onUpdate,
        );
        if (!await waitForReceipt(provider, approval, onUpdate)) {
          return { status: "pending" as const, transactions: [...transactions, { ...approval, status: "pending" as const }], depositId: null };
        }
        transactions.push({ ...approval, status: "confirmed" });
      }
      const wrap = await sendWalletTransaction(
        provider,
        account,
        funding.wrapper,
        encodeFunctionData({ abi: wrapperAbi, functionName: "wrap", args: [underlyingAmount] }),
        "wrap",
        onUpdate,
      );
      if (!await waitForReceipt(provider, wrap, onUpdate)) {
        return { status: "pending" as const, transactions: [...transactions, { ...wrap, status: "pending" as const }], depositId: null };
      }
      transactions.push({ ...wrap, status: "confirmed" });
    } else if (shortfall > 0n && funding.kind === "native-eth") {
      const wrap = await sendWalletTransaction(
        provider,
        account,
        funding.weth,
        encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
        "wrap",
        onUpdate,
        shortfall,
      );
      if (!await waitForReceipt(provider, wrap, onUpdate)) {
        return { status: "pending" as const, transactions: [...transactions, { ...wrap, status: "pending" as const }], depositId: null };
      }
      transactions.push({ ...wrap, status: "confirmed" });
    }
  }
  const allowanceData = `0xdd62ed3e${addressWord(account)}${addressWord(sourceVault)}`;
  const allowance = decodeHexInteger(await provider.request({
    method: "eth_call",
    params: [{ to: sourceToken, data: allowanceData }, "latest"],
  }));
  if (allowance < amount) {
    const approval = await sendWalletTransaction(
      provider,
      account,
      sourceToken,
      `0x095ea7b3${addressWord(sourceVault)}${uintWord(amount)}`,
      "approve",
      onUpdate,
    );
    if (!await waitForReceipt(provider, approval, onUpdate)) {
      return { status: "pending" as const, transactions: [{ ...approval, status: "pending" as const }], depositId: null };
    }
    transactions.push({ ...approval, status: "confirmed" });
  }

  const depositData = `0x7f63f618${addressWord(sourceToken)}${addressWord(userVault)}${uintWord(amount)}${uintWord(BigInt(purpose))}`;
  const deposit = await sendWalletTransaction(provider, account, sourceVault, depositData, "deposit", onUpdate);
  const receipt = await waitForReceipt(provider, deposit, onUpdate);
  if (!receipt) {
    return {
      status: "pending" as const,
      transactions: [...transactions, { step: "deposit" as const, hash: deposit.hash, status: "pending" as const }],
      depositId: null,
    };
  }

  const logs = Array.isArray(receipt.logs) ? receipt.logs as Array<{
    address?: unknown;
    topics?: unknown;
  }> : [];
  const log = logs.find(candidate => {
    const topics = candidate.topics;
    return typeof candidate.address === "string"
      && candidate.address.toLowerCase() === sourceVault.toLowerCase()
      && Array.isArray(topics)
      && typeof topics[0] === "string"
      && topics[0].toLowerCase() === SOURCE_DEPOSIT_TOPIC
      && typeof topics[1] === "string"
      && HASH_PATTERN.test(topics[1]);
  });
  if (!log || !Array.isArray(log.topics) || typeof log.topics[1] !== "string") {
    throw Object.assign(new Error("Robinhood confirmed the transaction but did not emit the expected MarketDeposit event."), {
      transaction: { step: "deposit", hash: deposit.hash, status: "confirmed" },
    });
  }
  return {
    status: "confirmed" as const,
    transactions: [...transactions, { ...deposit, status: "confirmed" as const }],
    depositId: log.topics[1],
    depositTransactionHash: deposit.hash,
  };
}
