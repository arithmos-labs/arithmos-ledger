export type MarketDepositStatusResult = {
  statusCode: number;
  payload: {
    status: string;
    message: string;
    transactionHash?: string;
    depositId?: string;
    marketId?: string;
    amount?: string;
    purpose?: number;
    destinationVault?: string;
    backingPosition?: { positionId: string; amount: string; unlockAt: string };
  };
};

export declare function getMarketDepositStatus(options?: {
  transactionHash?: string;
  owner?: string;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}): Promise<MarketDepositStatusResult>;
