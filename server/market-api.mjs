import { encodeAbiParameters, getAddress, keccak256, toBytes, toFunctionSelector } from "viem";
import {
  ROBINHOOD_ALLOWLIST_LISTING_DOMAIN,
  ROBINHOOD_ALLOWLIST_REGISTRATION_VERSION,
  ROBINHOOD_WETH_ADDRESS,
  arithmosMarketName,
  decimalWrapperName,
  decimalWrapperSymbol,
  findRobinhoodAllowlistedAsset,
  isNativeEthAddress,
} from "./robinhood-asset-allowlist.mjs";
import { rpcRequest } from './rpc-client.mjs';

const WRAPPER_SELECTORS = {
  predictWrapper: toFunctionSelector('function predictWrapper(address)'),
  wrapperOf: toFunctionSelector('function wrapperOf(address)'),
  underlyingOf: toFunctionSelector('function underlyingOf(address)'),
};

const PONS_LAUNCHES_URL = 'https://ponsfamily.com/api/launches';
const DEXSCREENER_TOKEN_PAIRS_URL = 'https://api.dexscreener.com/token-pairs/v1/robinhood';
const ROBINHOOD_CHAIN_ID = '0x1237';
const ARITHMOS_CHAIN_ID = '0x76aaea';
const DEFAULT_ROBINHOOD_RPC_URL = 'https://rpc.mainnet.chain.robinhood.com';
const DEFAULT_ARITHMOS_RPC_URL = 'https://rpc.arithmos.fun';
const TOKEN_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;

const PONS_FACTORIES = {
  v1: new Set([
    '0xf4fc0cd27fc8ecf17e55ee4c3f7201897df3eb75',
    '0xa5aab3f0c6eeadf30ef1d3eb997108e976351feb',
    '0x0c37a24f5d23a486fa692d1500881d698b1f77a4',
  ]),
  v2: new Set([
    '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e',
    '0x7e1eabd52ae29598e6483f72dcf1a70b14284db8',
    '0xd3c2280f23d813be8f9a6b5452753efff7799fd7',
  ]),
};

const LAUNCH_EVENT_TOPICS = {
  v1: '0xdb51ea9ad51ab453a65a4cb7e60c3cb378c9501bb002609f8f97778fb6c4235a',
  v2: '0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607',
  v3: '0x842c5bda411a0e2bd89d5c6ff6127908991b5ace838b8ffea29341800846f331',
};

const ROBINHOOD_EXPLORER_TOKEN_URL = 'https://robinhoodchain.blockscout.com/token';
// Stock and ETF logos by ticker (stockscan.io); USDG uses Global Dollar's official token icon.
const STOCK_LOGO_URL = 'https://storage.googleapis.com/files.stockscan.io/icons-stock';
const USDG_LOGO_URL = 'https://424565.fs1.hubspotusercontent-na1.net/hubfs/424565/GDN_USDG_Token_32x32.png';

/// Logo for an allowlisted asset: ETH for WETH/native ETH, the official USDG icon, or the ticker logo for
/// stock tokens. The UI falls back to initials when a ticker has no logo.
function allowlistLogoUrl(asset) {
  if (asset.symbol === 'WETH') return ETH_LOGO_URL;
  if (asset.symbol === 'USDG') return USDG_LOGO_URL;
  if (asset.kind === 'robinhood-stock' && /^[A-Z0-9.]{1,16}$/.test(asset.symbol)) {
    return `${STOCK_LOGO_URL}/${asset.symbol}.webp`;
  }
  return null;
}
// WETH and native ETH always show the ETH logo, not a registry/DEX image.
const ETH_LOGO_URL = 'https://assets.coingecko.com/coins/images/279/standard/ethereum.png?1696501628';

const timeoutSignal = () => AbortSignal.timeout(8_000);

async function fetchJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    headers: { accept: 'application/json', ...options.headers },
    signal: options.signal ?? timeoutSignal(),
  });
  if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}.`);
  return response.json();
}

async function rpc(fetchImpl, rpcUrl, method, params) {
  return rpcRequest(fetchImpl, rpcUrl, method, params, { label: 'Robinhood RPC' });
}

function abiAddress(value) {
  return `0x${String(value).slice(2).toLowerCase().padStart(64, '0')}`;
}

function decodeAbiAddress(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) return null;
  return `0x${value.slice(-40)}`;
}

async function verifyArithmosMarket({
  fetchImpl,
  env,
  sourceAddress,
  expectedName,
  expectedSymbol,
}) {
  const factoryAddress = env.ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS;
  if (!factoryAddress) return { status: 'not-configured' };
  if (!TOKEN_ADDRESS_PATTERN.test(factoryAddress)) return { status: 'invalid-configuration' };

  const arithmosRpcUrl = env.ARITHMOS_RPC_URL ?? DEFAULT_ARITHMOS_RPC_URL;
  try {
    const [chainId, factoryCode] = await Promise.all([
      rpc(fetchImpl, arithmosRpcUrl, 'eth_chainId', []),
      rpc(fetchImpl, arithmosRpcUrl, 'eth_getCode', [factoryAddress, 'latest']),
    ]);
    if (String(chainId).toLowerCase() !== ARITHMOS_CHAIN_ID) return { status: 'unavailable' };
    if (!hasCode(factoryCode)) return { status: 'factory-not-deployed' };

    const marketIdCall = `0x7b163bd9${BigInt(4_663).toString(16).padStart(64, '0')}${abiAddress(sourceAddress).slice(2)}`;
    const marketId = await rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [
      { to: factoryAddress, data: marketIdCall },
      'latest',
    ]);
    if (typeof marketId !== 'string' || !/^0x[0-9a-f]{64}$/i.test(marketId)) {
      return { status: 'unavailable' };
    }

    const tokenResult = await rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [
      { to: factoryAddress, data: `0xeeda379a${marketId.slice(2)}` },
      'latest',
    ]);
    const marketTokenAddress = decodeAbiAddress(tokenResult);
    if (!marketTokenAddress || /^0x0{40}$/i.test(marketTokenAddress)) {
      return { status: 'ready-to-create' };
    }

    const [tokenCode, sourceTokenResult, marketIdResult, nameResult, symbolResult, decimalsResult] = await Promise.all([
      rpc(fetchImpl, arithmosRpcUrl, 'eth_getCode', [marketTokenAddress, 'latest']),
      rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [{ to: marketTokenAddress, data: '0x5f8aaa69' }, 'latest']),
      rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [{ to: marketTokenAddress, data: '0x6ed71ede' }, 'latest']),
      rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [{ to: marketTokenAddress, data: '0x06fdde03' }, 'latest']),
      rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [{ to: marketTokenAddress, data: '0x95d89b41' }, 'latest']),
      rpc(fetchImpl, arithmosRpcUrl, 'eth_call', [{ to: marketTokenAddress, data: '0x313ce567' }, 'latest']),
    ]);
    const sourceToken = decodeAbiAddress(sourceTokenResult);
    const tokenDecimals = Number(BigInt(decimalsResult));
    if (
      !hasCode(tokenCode)
        || sourceToken?.toLowerCase() !== sourceAddress.toLowerCase()
        || String(marketIdResult).toLowerCase() !== marketId.toLowerCase()
        || decodeAbiString(nameResult) !== arithmosMarketName(expectedName, expectedSymbol)
        || decodeAbiString(symbolResult) !== expectedSymbol
        || tokenDecimals !== 18
    ) return { status: 'market-mismatch', marketTokenAddress };

    return { status: 'market-exists', marketTokenAddress };
  } catch {
    return { status: 'unavailable' };
  }
}

function hasCode(code) {
  return typeof code === 'string' && /^0x[0-9a-f]+$/i.test(code) && !/^0x0*$/i.test(code);
}

function decodeAbiString(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]*$/i.test(value) || value.length < 66) return null;
  const data = value.slice(2);
  try {
    const offset = Number(BigInt(`0x${data.slice(0, 64)}`)) * 2;
    if (Number.isSafeInteger(offset) && offset >= 64 && data.length >= offset + 64) {
      const length = Number(BigInt(`0x${data.slice(offset, offset + 64)}`));
      const start = offset + 64;
      const hex = data.slice(start, start + length * 2);
      if (Number.isSafeInteger(length) && hex.length === length * 2) {
        return Buffer.from(hex, 'hex').toString('utf8').replace(/\0+$/g, '');
      }
    }
  } catch {
    // Some ERC-20s return bytes32 for name/symbol instead of ABI strings.
  }
  return Buffer.from(data.slice(0, 64), 'hex').toString('utf8').replace(/\0+$/g, '') || null;
}

function resolveArtwork(artwork) {
  if (typeof artwork !== 'string') return null;
  if (artwork.startsWith('ipfs://')) {
    const cid = artwork.slice('ipfs://'.length).replace(/^ipfs\//, '').split(/[?#]/, 1)[0];
    if (!/^[a-zA-Z0-9]+$/.test(cid)) return null;
    return `https://dbk-vercel.vercel.app/api/ipfs/content/${cid}?variant=card`;
  }
  try {
    const url = new URL(artwork);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (!['cdn.dexscreener.com', 'ipfs.io', 'dbk-vercel.vercel.app', 'assets.coingecko.com'].includes(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function chooseDexPair(pairs, tokenAddress) {
  if (!Array.isArray(pairs)) return null;
  const token = tokenAddress.toLowerCase();
  const choices = pairs
    .filter(pair => pair?.chainId === 'robinhood')
    .map(pair => {
      const base = pair.baseToken?.address?.toLowerCase();
      const quote = pair.quoteToken?.address?.toLowerCase();
      const priceUsd = Number(pair.priceUsd);
      const priceNative = Number(pair.priceNative);
      const liquidityUsd = Number(pair.liquidity?.usd ?? 0);
      const price = base === token
        ? priceUsd
        : quote === token && priceNative > 0
          ? priceUsd / priceNative
          : Number.NaN;
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(liquidityUsd) || liquidityUsd <= 0) return null;
      return { pair, priceUsd: price, liquidityUsd };
    })
    .filter(Boolean)
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd);
  return choices[0] ?? null;
}

/// DEX Screener's pair.info.imageUrl belongs to the pair's base token. When the looked-up token is the
/// quote side (e.g. PONS/WETH for WETH), that image is another token's logo, so it must not be used.
export function dexImageFor(dexPair, tokenAddress) {
  const base = dexPair?.pair?.baseToken?.address;
  if (typeof base !== 'string' || base.toLowerCase() !== tokenAddress.toLowerCase()) return null;
  return resolveArtwork(dexPair.pair.info?.imageUrl);
}

// Pons V3 launches go through the same proxy factory contracts as V2.
PONS_FACTORIES.v3 = PONS_FACTORIES.v2;

function normalizedVersion(value) {
  return value === 'v1' || value === 'v2' || value === 'v3' ? value : null;
}

function unsupported(message, listing) {
  return {
    statusCode: 200,
    payload: { status: 'unsupported', message, candidate: listing },
  };
}

export function createPonsListingHash({ token, factory, protocol, launchBlock, name, symbol, decimals }) {
  const version = Number(protocol.slice(1));
  return keccak256(encodeAbiParameters(
    [
      { type: "address" },
      { type: "address" },
      { type: "uint8" },
      { type: "uint256" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "uint8" },
    ],
    [
      token,
      factory,
      version,
      BigInt(launchBlock),
      keccak256(toBytes(name)),
      keccak256(toBytes(symbol)),
      decimals,
    ],
  ));
}

function createRobinhoodAllowlistHash({ token, name, symbol, decimals }) {
  return keccak256(encodeAbiParameters(
    [
      { type: "bytes32" },
      { type: "address" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "uint8" },
    ],
    [
      keccak256(toBytes(ROBINHOOD_ALLOWLIST_LISTING_DOMAIN)),
      token,
      keccak256(toBytes(name)),
      keccak256(toBytes(symbol)),
      decimals,
    ],
  ));
}

function wrapperFactoryAddress(env) {
  const value = env.ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS || '';
  return TOKEN_ADDRESS_PATTERN.test(value) ? value : null;
}

async function wrapperCall(fetchImpl, rpcUrl, factory, selector, address) {
  const result = await rpc(fetchImpl, rpcUrl, 'eth_call', [
    { to: factory, data: `${selector}${abiAddress(address).slice(2)}` },
    'latest',
  ]);
  return decodeAbiAddress(result);
}

async function lookupAllowlistedRobinhoodMarket(asset, contractAddress, { fetchImpl, env }) {
  contractAddress = getAddress(contractAddress);
  const robinhoodRpcUrl = env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL;
  const fallback = { address: contractAddress, name: asset.label, symbol: asset.symbol, protocol: 'robinhood' };
  let chainId;
  let tokenCode;
  let nameResult;
  let symbolResult;
  let decimalsResult;
  try {
    [chainId, tokenCode, nameResult, symbolResult, decimalsResult] = await Promise.all([
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_chainId', []),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_getCode', [contractAddress, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_call', [{ to: contractAddress, data: '0x06fdde03' }, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_call', [{ to: contractAddress, data: '0x95d89b41' }, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_call', [{ to: contractAddress, data: '0x313ce567' }, 'latest']),
    ]);
  } catch {
    return { statusCode: 503, payload: { status: 'unavailable', message: 'Robinhood Chain verification is temporarily unavailable.' } };
  }
  if (String(chainId).toLowerCase() !== ROBINHOOD_CHAIN_ID) {
    return { statusCode: 503, payload: { status: 'unavailable', message: 'The configured Robinhood RPC returned an unexpected chain ID.' } };
  }
  if (!hasCode(tokenCode)) {
    return unsupported('The allowlisted token has no contract code on Robinhood Chain.', fallback);
  }
  const onChainName = decodeAbiString(nameResult);
  const onChainSymbol = decodeAbiString(symbolResult);
  let onChainDecimals;
  try {
    onChainDecimals = Number(BigInt(decimalsResult));
  } catch {
    onChainDecimals = Number.NaN;
  }
  if (!onChainName || onChainSymbol !== asset.symbol || !Number.isInteger(onChainDecimals)) {
    return unsupported('On-chain token metadata does not match the Robinhood allowlist entry.', fallback);
  }
  let wrapper = null;
  if (onChainDecimals !== 18) {
    const factory = wrapperFactoryAddress(env);
    if (onChainDecimals > 18 || !factory) {
      return unsupported(onChainDecimals > 18
        ? `${asset.symbol} uses ${onChainDecimals} decimals; only tokens with up to 18 decimals are supported.`
        : `${asset.symbol} uses ${onChainDecimals} decimals and needs the 18-decimal wrapper, which is not configured yet.`, {
        ...fallback,
        decimals: onChainDecimals,
      });
    }
    try {
      const [predicted, deployed] = await Promise.all([
        wrapperCall(fetchImpl, robinhoodRpcUrl, factory, WRAPPER_SELECTORS.predictWrapper, contractAddress),
        wrapperCall(fetchImpl, robinhoodRpcUrl, factory, WRAPPER_SELECTORS.wrapperOf, contractAddress),
      ]);
      if (!predicted || /^0x0{40}$/i.test(predicted)) throw new Error('No wrapper address.');
      wrapper = {
        address: getAddress(predicted),
        factory: getAddress(factory),
        underlying: contractAddress,
        underlyingSymbol: asset.symbol,
        underlyingDecimals: onChainDecimals,
        scale: (10n ** BigInt(18 - onChainDecimals)).toString(),
        deployed: Boolean(deployed && deployed.toLowerCase() === predicted.toLowerCase()),
      };
    } catch {
      return { statusCode: 503, payload: { status: 'unavailable', message: 'The 18-decimal wrapper factory could not be read on Robinhood Chain.' } };
    }
  }
  // Wrapper markets register the wrapper token, which has its own distinct name and symbol
  // ("Arithmos USDG" / "arithmUSDG") and 18 decimals.
  const marketSource = wrapper ? wrapper.address : contractAddress;
  const marketDecimals = 18;
  const tokenName = wrapper ? decimalWrapperName(asset.symbol) : onChainName;
  const tokenSymbol = wrapper ? decimalWrapperSymbol(asset.symbol) : onChainSymbol;
  const marketName = arithmosMarketName(tokenName, tokenSymbol);
  if (!marketName) {
    return unsupported('The token symbol exceeds Arithmos market-token limits.', fallback);
  }

  let dexPairs = [];
  try {
    dexPairs = await fetchJson(fetchImpl, `${DEXSCREENER_TOKEN_PAIRS_URL}/${contractAddress}`);
  } catch {
    // Price data is optional for allowlisted assets.
  }
  const dexPair = chooseDexPair(dexPairs, contractAddress);
  // The underlying asset's logo is used for wrapper markets too (USDG keeps the USDG icon).
  const assetLogo = allowlistLogoUrl(asset);
  const marketFactory = await verifyArithmosMarket({
    fetchImpl,
    env,
    sourceAddress: marketSource,
    expectedName: tokenName,
    expectedSymbol: tokenSymbol,
  });

  // The app shows the original token (Global Dollar · USDG) on the Robinhood side; the
  // wrapper's own name and symbol are only shown for the Arithmos Ledger token.
  const displayName = wrapper ? (arithmosMarketName(onChainName, onChainSymbol) ?? onChainName) : marketName;
  return {
    statusCode: 200,
    payload: {
      status: 'eligible',
      candidate: {
        address: marketSource,
        ...(wrapper ? { wrapper } : {}),
        name: displayName,
        symbol: onChainSymbol,
        arithmosName: marketName,
        arithmosSymbol: tokenSymbol,
        protocol: 'robinhood',
        sourceKind: asset.kind,
        ponsVersion: asset.kindLabel,
        sourceLabel: asset.kindLabel,
        registrationVersion: ROBINHOOD_ALLOWLIST_REGISTRATION_VERSION,
        sourceFactory: null,
        launchBlock: null,
        decimals: marketDecimals,
        listingHash: createRobinhoodAllowlistHash({
          token: marketSource,
          name: tokenName,
          symbol: tokenSymbol,
          decimals: marketDecimals,
        }),
        priceUsd: dexPair?.priceUsd ?? null,
        pricePairAddress: dexPair?.pair?.pairAddress ?? null,
        priceLiquidityUsd: dexPair?.liquidityUsd ?? null,
        priceSource: dexPair ? 'DEX Screener' : null,
        imageUrl: assetLogo ?? dexImageFor(dexPair, contractAddress),
        listingUrl: `${ROBINHOOD_EXPLORER_TOKEN_URL}/${contractAddress}`,
        marketFactoryStatus: marketFactory.status,
        ...(marketFactory.marketTokenAddress ? { marketTokenAddress: marketFactory.marketTokenAddress } : {}),
      },
    },
  };
}

// Verified lookups are reused briefly: the listing, metadata and market mapping are
// effectively permanent, and repeating ~10 RPC calls per market on every page load is
// what pushed the public Robinhood RPC and the Arithmos gateway into rate limits.
const LOOKUP_CACHE_MS = 60_000;
const lookupCacheByFetch = new WeakMap();

export async function lookupPonsMarket(address, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const key = typeof address === 'string' ? address.trim().toLowerCase() : '';
  const cache = typeof fetchImpl === 'function'
    ? (lookupCacheByFetch.get(fetchImpl) ?? lookupCacheByFetch.set(fetchImpl, new Map()).get(fetchImpl))
    : null;
  const hit = cache?.get(key);
  if (hit && Date.now() - hit.at < LOOKUP_CACHE_MS) return hit.result;
  const result = await lookupPonsMarketUncached(address, options);
  if (cache && result?.statusCode === 200 && result.payload?.status === 'eligible') {
    if (cache.size > 2_000) cache.clear();
    cache.set(key, { at: Date.now(), result });
  }
  return result;
}

async function lookupPonsMarketUncached(address, {
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  const contractAddress = typeof address === 'string' ? address.trim() : '';
  if (!TOKEN_ADDRESS_PATTERN.test(contractAddress)) {
    return { statusCode: 400, payload: { status: 'invalid', contractAddress } };
  }

  if (isNativeEthAddress(contractAddress)) {
    // Native ETH has no token contract; it uses the WETH market and is wrapped with WETH.deposit().
    const weth = findRobinhoodAllowlistedAsset(ROBINHOOD_WETH_ADDRESS);
    const result = await lookupAllowlistedRobinhoodMarket(weth, ROBINHOOD_WETH_ADDRESS, { fetchImpl, env });
    if (result.payload.status === 'eligible') {
      result.payload.candidate = { ...result.payload.candidate, nativeEth: true, inputAddress: contractAddress };
    }
    return result;
  }
  const allowlisted = findRobinhoodAllowlistedAsset(contractAddress);
  if (allowlisted) return lookupAllowlistedRobinhoodMarket(allowlisted, contractAddress, { fetchImpl, env });
  const factory = wrapperFactoryAddress(env);
  if (factory) {
    // A registered market's source token may be a wrapper; resolve it back to its allowlisted underlying.
    let underlying = null;
    try {
      underlying = await wrapperCall(fetchImpl, env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL, factory, WRAPPER_SELECTORS.underlyingOf, contractAddress);
    } catch {
      underlying = null;
    }
    const underlyingAsset = underlying && !/^0x0{40}$/i.test(underlying) ? findRobinhoodAllowlistedAsset(underlying) : null;
    if (underlyingAsset) {
      const result = await lookupAllowlistedRobinhoodMarket(underlyingAsset, underlying, { fetchImpl, env });
      if (result.payload.status === 'eligible' && result.payload.candidate.address.toLowerCase() !== contractAddress.toLowerCase()) {
        return unsupported('The wrapper does not match its factory record.', { address: contractAddress });
      }
      return result;
    }
  }

  const normalizedAddress = contractAddress.toLowerCase();
  const robinhoodRpcUrl = env.ROBINHOOD_RPC_URL ?? DEFAULT_ROBINHOOD_RPC_URL;
  let response;
  try {
    response = await fetchJson(fetchImpl, `${PONS_LAUNCHES_URL}?q=${encodeURIComponent(contractAddress)}`);
  } catch {
    return { statusCode: 502, payload: { status: 'unavailable', message: 'PonsFamily listing data is temporarily unavailable.' } };
  }
  if (!response || !Array.isArray(response.items)) {
    return { statusCode: 502, payload: { status: 'unavailable', message: 'PonsFamily returned an unexpected listing response.' } };
  }

  const launch = response.items.find(item =>
    typeof item?.address === 'string' && item.address.toLowerCase() === normalizedAddress,
  );
  if (!launch) {
    return { statusCode: 404, payload: { status: 'not-listed', contractAddress } };
  }

  const protocol = normalizedVersion(launch.protocol);
  const sourceFactory = launch.factory?.toLowerCase();
  if (!protocol || !PONS_FACTORIES[protocol].has(sourceFactory)) {
    return unsupported('The launch does not match a documented PonsFamily factory and protocol version.', {
      address: contractAddress,
      name: String(launch.name ?? ''),
      symbol: String(launch.symbol ?? ''),
      protocol: launch.protocol ?? null,
    });
  }

  const decimalsFromListing = Number(launch.decimals);
  const launchBlock = Number(launch.launchedBlock ?? launch.deployedBlock);
  if (!Number.isInteger(launchBlock) || launchBlock <= 0) {
    return unsupported('PonsFamily did not provide a valid launch block for on-chain verification.', {
      address: contractAddress,
      name: String(launch.name ?? ''),
      symbol: String(launch.symbol ?? ''),
      protocol,
    });
  }

  let chainId;
  let currentBlock;
  let tokenCode;
  let factoryCode;
  let launchLogs;
  let nameResult;
  let symbolResult;
  let decimalsResult;
  try {
    [chainId, currentBlock, tokenCode, factoryCode, launchLogs, nameResult, symbolResult, decimalsResult] = await Promise.all([
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_chainId', []),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_blockNumber', []),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_getCode', [contractAddress, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_getCode', [sourceFactory, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_getLogs', [{
        address: sourceFactory,
        fromBlock: `0x${launchBlock.toString(16)}`,
        toBlock: `0x${launchBlock.toString(16)}`,
        topics: [
          LAUNCH_EVENT_TOPICS[protocol],
          `0x${normalizedAddress.slice(2).padStart(64, '0')}`,
        ],
      }]),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_call', [{ to: contractAddress, data: '0x06fdde03' }, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_call', [{ to: contractAddress, data: '0x95d89b41' }, 'latest']),
      rpc(fetchImpl, robinhoodRpcUrl, 'eth_call', [{ to: contractAddress, data: '0x313ce567' }, 'latest']),
    ]);
  } catch {
    return { statusCode: 503, payload: { status: 'unavailable', message: 'Robinhood Chain verification is temporarily unavailable.' } };
  }

  if (String(chainId).toLowerCase() !== ROBINHOOD_CHAIN_ID) {
    return { statusCode: 503, payload: { status: 'unavailable', message: 'The configured Robinhood RPC returned an unexpected chain ID.' } };
  }
  if (!hasCode(tokenCode) || !hasCode(factoryCode)) {
    return unsupported('The token or its reported PonsFamily factory has no contract code on Robinhood Chain.', {
      address: contractAddress,
      name: String(launch.name ?? ''),
      symbol: String(launch.symbol ?? ''),
      protocol,
    });
  }
  const currentBlockNumber = Number.parseInt(String(currentBlock), 16);
  if (!Number.isSafeInteger(currentBlockNumber) || launchBlock > currentBlockNumber) {
    return unsupported('The reported launch block is not finalized on Robinhood Chain.', {
      address: contractAddress,
      name: String(launch.name ?? ''),
      symbol: String(launch.symbol ?? ''),
      protocol,
    });
  }

  const matchingLaunchLog = Array.isArray(launchLogs) && launchLogs.some(log =>
    log?.address?.toLowerCase() === sourceFactory &&
    log?.topics?.[0]?.toLowerCase() === LAUNCH_EVENT_TOPICS[protocol] &&
    log?.topics?.[1]?.toLowerCase() === `0x${normalizedAddress.slice(2).padStart(64, '0')}`,
  );
  if (!matchingLaunchLog) {
    return unsupported('No matching PonsFamily launch event was found at the reported block.', {
      address: contractAddress,
      name: String(launch.name ?? ''),
      symbol: String(launch.symbol ?? ''),
      protocol,
    });
  }

  const onChainName = decodeAbiString(nameResult);
  const onChainSymbol = decodeAbiString(symbolResult);
  let onChainDecimals;
  try {
    onChainDecimals = Number(BigInt(decimalsResult));
  } catch {
    onChainDecimals = Number.NaN;
  }
  if (!onChainName || !onChainSymbol || !Number.isInteger(onChainDecimals) ||
      onChainName !== launch.name || onChainSymbol !== launch.symbol ||
      onChainDecimals !== decimalsFromListing) {
    return unsupported('PonsFamily metadata does not match the token contract on Robinhood Chain.', {
      address: contractAddress,
      name: String(launch.name ?? ''),
      symbol: String(launch.symbol ?? ''),
      protocol,
    });
  }
  if (!arithmosMarketName(onChainName, onChainSymbol)) {
    return unsupported('The token symbol exceeds Arithmos market-token limits.', {
      address: contractAddress,
      name: onChainName,
      symbol: onChainSymbol,
      protocol,
    });
  }
  if (onChainDecimals !== 18) {
    return unsupported('Only 18-decimal PonsFamily tokens can use the current 1:1 Arithmos market design.', {
      address: contractAddress,
      name: onChainName,
      symbol: onChainSymbol,
      protocol,
      decimals: onChainDecimals,
    });
  }

  let dexPairs = [];
  try {
    dexPairs = await fetchJson(fetchImpl, `${DEXSCREENER_TOKEN_PAIRS_URL}/${contractAddress}`);
  } catch {
    // A valid Pons listing remains valid when the independent price source is offline.
  }
  const dexPair = chooseDexPair(dexPairs, contractAddress);
  const ponsArtwork = resolveArtwork(launch.artwork);
  const dexArtwork = dexImageFor(dexPair, contractAddress);
  const marketFactory = await verifyArithmosMarket({
    fetchImpl,
    env,
    sourceAddress: contractAddress,
    expectedName: onChainName,
    expectedSymbol: onChainSymbol,
  });

  return {
    statusCode: 200,
    payload: {
      status: 'eligible',
      candidate: {
        address: contractAddress,
        name: onChainName,
        symbol: onChainSymbol,
        protocol,
        sourceKind: 'pons',
        ponsVersion: `Pons V${protocol.slice(1)}`,
        sourceLabel: `PonsFamily · Pons V${protocol.slice(1)}`,
        registrationVersion: Number(protocol.slice(1)),
        sourceFactory,
        launchBlock,
        decimals: onChainDecimals,
        listingHash: createPonsListingHash({
          token: contractAddress,
          factory: sourceFactory,
          protocol,
          launchBlock,
          name: onChainName,
          symbol: onChainSymbol,
          decimals: onChainDecimals,
        }),
        priceUsd: dexPair?.priceUsd ?? null,
        pricePairAddress: dexPair?.pair?.pairAddress ?? null,
        priceLiquidityUsd: dexPair?.liquidityUsd ?? null,
        priceSource: dexPair ? 'DEX Screener' : null,
        imageUrl: dexArtwork ?? ponsArtwork,
        listingUrl: `https://ponsfamily.com/launchpad/${normalizedAddress}`,
        marketFactoryStatus: marketFactory.status,
        ...(marketFactory.marketTokenAddress ? { marketTokenAddress: marketFactory.marketTokenAddress } : {}),
      },
    },
  };
}
