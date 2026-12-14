export type FeeClaimProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export type FeeClaimResult = {
  status: "confirmed" | "pending";
  transactionHash: string;
  claimId?: string;
  blockNumber?: string;
};

export declare function claimMarketFees(options: {
  provider: FeeClaimProvider;
  account: string;
  sourceVault: string;
  marketId: string;
  amount: string;
  kind: "creator" | "backer";
  onSubmitted?: (transactionHash: string) => void;
}): Promise<FeeClaimResult>;
