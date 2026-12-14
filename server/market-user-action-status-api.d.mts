export declare function getMarketUserActionStatus(options?: {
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
    requestId?: string;
    marketId?: string;
    recipient?: string;
    grossAmount?: string;
    kind?: string;
    sourceReleased?: boolean;
    sourceTransactionHash?: string;
  };
}>;
