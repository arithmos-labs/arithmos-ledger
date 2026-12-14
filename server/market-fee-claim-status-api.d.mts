export declare function getMarketFeeClaimStatus(options?: {
  transactionHash?: string;
  owner?: string;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}): Promise<{
  statusCode: number;
  payload: {
    status: string;
    message: string;
    transactionHash?: string;
    claimId?: string;
    marketId?: string;
    amount?: string;
  };
}>;
