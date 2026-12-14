import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { encodeAbiParameters, keccak256, toBytes, toFunctionSelector } from 'viem';
import { dexImageFor, lookupPonsMarket } from './market-api.mjs';

const AAPL = '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9';

function response(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function abiString(value) {
  const bytes = Buffer.from(value, 'utf8');
  const length = BigInt(bytes.length).toString(16).padStart(64, '0');
  const padded = bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0');
  return `0x${(32n).toString(16).padStart(64, '0')}${length}${padded}`;
}

function createFetch({ symbol = 'AAPL', decimals = 18 } = {}) {
  return async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith('https://ponsfamily.com/')) throw new Error('Allowlisted assets must not query PonsFamily.');
    if (url.startsWith('https://api.dexscreener.com/')) return response([]);
    const request = JSON.parse(options.body);
    if (request.method === 'eth_chainId') return response({ result: '0x1237' });
    if (request.method === 'eth_getCode') return response({ result: '0x6000' });
    if (request.method === 'eth_call') {
      const data = request.params[0].data;
      if (data === '0x06fdde03') return response({ result: abiString('Apple • Robinhood Token') });
      if (data === '0x95d89b41') return response({ result: abiString(symbol) });
      if (data === '0x313ce567') return response({ result: `0x${decimals.toString(16).padStart(64, '0')}` });
    }
    throw new Error(`Unexpected request ${url} ${request.method}`);
  };
}

test('allowlisted Robinhood stock is eligible without a PonsFamily listing', async () => {
  const result = await lookupPonsMarket(AAPL, { fetchImpl: createFetch(), env: {} });
  assert.equal(result.payload.status, 'eligible');
  const candidate = result.payload.candidate;
  assert.equal(candidate.name, 'Apple');
  assert.equal(candidate.symbol, 'AAPL');
  assert.equal(candidate.sourceKind, 'robinhood-stock');
  assert.equal(candidate.sourceLabel, 'Robinhood Tokenized Stock');
  assert.equal(candidate.registrationVersion, 1);
  assert.equal(candidate.marketFactoryStatus, 'not-configured');
  const expectedHash = keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint8' }],
    [keccak256(toBytes('ARITHMOS_ROBINHOOD_ALLOWLIST_V1')), AAPL, keccak256(toBytes('Apple • Robinhood Token')), keccak256(toBytes('AAPL')), 18],
  ));
  assert.equal(candidate.listingHash, expectedHash);
});

test('allowlisted asset with non-18 decimals or a different symbol is unsupported', async () => {
  const sixDecimals = await lookupPonsMarket(AAPL, { fetchImpl: createFetch({ decimals: 6 }), env: {} });
  assert.equal(sixDecimals.payload.status, 'unsupported');
  assert.match(sixDecimals.payload.message, /6 decimals/);
  const wrongSymbol = await lookupPonsMarket(AAPL, { fetchImpl: createFetch({ symbol: 'FAKE' }), env: {} });
  assert.equal(wrongSymbol.payload.status, 'unsupported');
});

const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const WRAPPER_FACTORY = '0x00000000000000000000000000000000000000E5';
const WRAPPER = '0x00000000000000000000000000000000000000D4';

function word(address) {
  return `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
}

function createAssetFetch({ deployed = true } = {}) {
  const metadata = {
    [WETH.toLowerCase()]: ['Wrapped Ether', 'WETH', 18],
    [USDG.toLowerCase()]: ['Global Dollar', 'USDG', 6],
  };
  return async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith('https://ponsfamily.com/')) throw new Error('Allowlisted assets must not query PonsFamily.');
    if (url.startsWith('https://api.dexscreener.com/')) return response([]);
    const request = JSON.parse(options.body);
    if (request.method === 'eth_chainId') return response({ result: '0x1237' });
    if (request.method === 'eth_getCode') return response({ result: '0x6000' });
    if (request.method === 'eth_call') {
      const { to, data } = request.params[0];
      if (to.toLowerCase() === WRAPPER_FACTORY.toLowerCase()) {
        const arg = `0x${data.slice(-40)}`.toLowerCase();
        if (data.startsWith(toFunctionSelector('function predictWrapper(address)'))) return response({ result: word(WRAPPER) });
        if (data.startsWith(toFunctionSelector('function wrapperOf(address)'))) return response({ result: word(deployed ? WRAPPER : `0x${'0'.repeat(40)}`) });
        if (data.startsWith(toFunctionSelector('function underlyingOf(address)'))) return response({ result: word(arg === WRAPPER.toLowerCase() ? USDG : `0x${'0'.repeat(40)}`) });
      }
      const [name, symbol, decimals] = metadata[to.toLowerCase()];
      if (data === '0x06fdde03') return response({ result: abiString(name) });
      if (data === '0x95d89b41') return response({ result: abiString(symbol) });
      if (data === '0x313ce567') return response({ result: `0x${decimals.toString(16).padStart(64, '0')}` });
    }
    throw new Error(`Unexpected request ${url} ${request.method}`);
  };
}

test('native ETH sentinels resolve to the WETH market', async () => {
  for (const sentinel of ['0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', '0x0000000000000000000000000000000000000000']) {
    const result = await lookupPonsMarket(sentinel, { fetchImpl: createAssetFetch(), env: {} });
    assert.equal(result.payload.status, 'eligible');
    assert.equal(result.payload.candidate.address, WETH);
    assert.equal(result.payload.candidate.nativeEth, true);
    assert.equal(result.payload.candidate.inputAddress, sentinel);
  }
});

test('6-decimal allowlisted token routes through its 18-decimal wrapper', async () => {
  const env = { ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS: WRAPPER_FACTORY };
  const result = await lookupPonsMarket(USDG, { fetchImpl: createAssetFetch({ deployed: false }), env });
  assert.equal(result.payload.status, 'eligible');
  const candidate = result.payload.candidate;
  assert.equal(candidate.address, WRAPPER);
  assert.equal(candidate.decimals, 18);
  assert.deepEqual(candidate.wrapper, {
    address: WRAPPER,
    factory: WRAPPER_FACTORY,
    underlying: USDG,
    underlyingSymbol: 'USDG',
    underlyingDecimals: 6,
    scale: (10n ** 12n).toString(),
    deployed: false,
  });
  // The wrapper market uses its own distinct name and symbol, never a copy of USDG.
  assert.equal(candidate.name, 'Global Dollar');
  assert.equal(candidate.symbol, 'USDG');
  assert.equal(candidate.arithmosName, 'Arithmos USDG');
  assert.equal(candidate.arithmosSymbol, 'arithmUSDG');

  // Directory/portfolio look up the registered wrapper address and must resolve the same candidate.
  const byWrapper = await lookupPonsMarket(WRAPPER, { fetchImpl: createAssetFetch(), env });
  assert.equal(byWrapper.payload.status, 'eligible');
  assert.equal(byWrapper.payload.candidate.wrapper.underlying, USDG);

  const unconfigured = await lookupPonsMarket(USDG, { fetchImpl: createAssetFetch(), env: {} });
  assert.equal(unconfigured.payload.status, 'unsupported');
  assert.match(unconfigured.payload.message, /wrapper/);
});

test('allowlisted assets use ticker stock logos, the USDG icon, and the ETH logo', async () => {
  const env = { ROBINHOOD_DECIMAL_WRAPPER_FACTORY_ADDRESS: WRAPPER_FACTORY };
  const fetchImpl = async (input, options) => {
    if (options?.body && JSON.parse(options.body).params?.[0]?.to?.toLowerCase() === AAPL.toLowerCase()) {
      return createFetch()(input, options);
    }
    return createAssetFetch()(input, options);
  };
  const stock = await lookupPonsMarket(AAPL, { fetchImpl, env });
  assert.equal(stock.payload.candidate.imageUrl, 'https://storage.googleapis.com/files.stockscan.io/icons-stock/AAPL.webp');
  const usdg = await lookupPonsMarket(USDG, { fetchImpl, env });
  assert.equal(usdg.payload.candidate.imageUrl, 'https://424565.fs1.hubspotusercontent-na1.net/hubfs/424565/GDN_USDG_Token_32x32.png');
  const eth = await lookupPonsMarket('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', { fetchImpl, env });
  assert.match(eth.payload.candidate.imageUrl, /assets\.coingecko\.com\/coins\/images\/279\//);
  const weth = await lookupPonsMarket(WETH, { fetchImpl, env });
  assert.equal(weth.payload.candidate.imageUrl, eth.payload.candidate.imageUrl);
});

test('a DEX pair image is only used when the token is the base side of the pair', () => {
  const token = '0x00000000000000000000000000000000000000aa';
  const other = '0x00000000000000000000000000000000000000cc';
  const pair = base => ({ pair: { baseToken: { address: base }, info: { imageUrl: 'https://cdn.dexscreener.com/cms/images/base.png' } } });
  assert.equal(dexImageFor(pair(other), token), null);
  assert.equal(dexImageFor(pair(token), token), 'https://cdn.dexscreener.com/cms/images/base.png');
  assert.equal(dexImageFor(null, token), null);
});
