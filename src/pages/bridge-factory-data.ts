export type FactoryCandidate = {
  address: string;
  name: string;
  symbol: string;
  protocol: 'v1' | 'v2' | 'v3' | 'robinhood';
  /** 'pons' for PonsFamily launches; Robinhood allowlist assets otherwise. */
  sourceKind?: 'pons' | 'robinhood-stock' | 'robinhood-asset';
  /** Display label, e.g. "Pons V2" or "Robinhood Tokenized Stock". */
  ponsVersion: string;
  sourceLabel?: string;
  /** Version byte sent to RobinhoodMarketVault.registerMarket (1-3). */
  registrationVersion?: number;
  /** Set for <18-decimal allowlisted tokens: `address` above is the wrapper, `underlying` the original token. */
  wrapper?: MarketWrapper;
  /** Set when the user searched native ETH; `address` is the WETH market token. */
  nativeEth?: boolean;
  inputAddress?: string;
  sourceFactory: string | null;
  launchBlock: number | null;
  decimals: number;
  listingHash: `0x${string}`;
  priceUsd: number | null;
  pricePairAddress: string | null;
  priceLiquidityUsd: number | null;
  priceSource: string | null;
  imageUrl: string | null;
  listingUrl: string;
  marketFactoryStatus:
    | 'not-configured'
    | 'invalid-configuration'
    | 'unavailable'
    | 'factory-not-deployed'
    | 'ready-to-create'
    | 'market-exists'
    | 'market-mismatch';
  marketTokenAddress?: string;
  /** Name and symbol of the Arithmos Ledger token when they differ (Arithmos USDG / arithmUSDG). */
  arithmosName?: string;
  arithmosSymbol?: string;
};

export type MarketWrapper = {
  /** Symbol of the original token (e.g. USDG); the wrapper itself is arithm<symbol>. */
  underlyingSymbol?: string;
  address: string;
  factory: string;
  underlying: string;
  underlyingDecimals: number;
  /** 10^(18 - underlyingDecimals), as a decimal string. */
  scale: string;
  deployed: boolean;
};

export type FactoryLookupResult =
  | { status: 'invalid'; contractAddress: string }
  | { status: 'not-listed'; contractAddress: string }
  | { status: 'eligible'; candidate: FactoryCandidate }
  | { status: 'unsupported'; message: string; candidate?: Partial<FactoryCandidate> }
  | { status: 'unavailable'; message: string };

export function shortContractAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-6)}`;
}
