export type MarketBackingPosition = {
  positionId: string;
  marketId: string;
  marketToken: string;
  userVault: string;
  owner: string;
  amount: string;
  unlockAt: string;
};

export declare function getMarketBackingPositions(options?: {
  owner?: string;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}): Promise<{
  statusCode: number;
  payload: {
    status: string;
    message: string;
    positions: MarketBackingPosition[];
  };
}>;
