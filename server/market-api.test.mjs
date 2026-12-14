import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, keccak256, toBytes } from 'viem';
import { lookupPonsMarket } from './market-api.mjs';

const TOKEN = '0x39dBED3a2bd333467115dE45665cC57F813C4571';
const TOKEN_TOPIC = `0x${TOKEN.slice(2).toLowerCase().padStart(64, '0')}`;
const FACTORY = '0x0c37a24f5d23a486fa692d1500881d698b1f77a4';
const V1_LAUNCH_TOPIC = '0xdb51ea9ad51ab453a65a4cb7e60c3cb378c9501bb002609f8f97778fb6c4235a';
const ARITHMOS_FACTORY = '0x00000000000000000000000000000000000000fa';
const ARITHMOS_MARKET_TOKEN = '0x00000000000000000000000000000000000000bb';
const MARKET_ID = `0x${'11'.repeat(32)}`;

function response(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function abiString(value) {
  const bytes = Buffer.from(value, 'utf8');
  const length = BigInt(bytes.length).toString(16).padStart(64, '0');
  const padded = bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0');
  return `0x${(32n).toString(16).padStart(64, '0')}${length}${padded}`;
}

function createFetch({
  includeLaunchLog = true,
  chainId = '0x1237',
  tokenDecimals = 18,
  listingAddress = TOKEN,
  listingFactory = FACTORY,
  arithmosChainId = '0x76aaea',
  existingMarket = false,
  marketSourceToken = TOKEN,
} = {}) {
  return async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith('https://ponsfamily.com/api/launches?')) {
      return response({
        items: [{
          address: listingAddress,
          name: 'Pons',
          symbol: 'PONS',
          protocol: 'v1',
          factory: listingFactory,
          launchedBlock: 10,
          decimals: tokenDecimals,
          artwork: 'ipfs://bafybeiehcgbqotmir6tqi76eorpihucphlry53cx3mmnxgmqjjxpwherwq',
        }],
      });
    }
    if (url.startsWith('https://api.dexscreener.com/token-pairs/v1/robinhood/')) {
      return response([{
        chainId: 'robinhood',
        pairAddress: '0x00000000000000000000000000000000000000aa',
        baseToken: { address: TOKEN, name: 'Pons', symbol: 'PONS' },
        quoteToken: { address: '0x0000000000000000000000000000000000000001', name: 'Wrapped Ether', symbol: 'WETH' },
        priceUsd: '12.349',
        liquidity: { usd: 100_000 },
        info: { imageUrl: 'https://cdn.dexscreener.com/token-image/example' },
      }]);
    }
    if (url === 'https://rpc.mainnet.chain.robinhood.com') {
      const request = JSON.parse(options.body);
      const method = request.method;
      const params = request.params;
      if (method === 'eth_chainId') return response({ result: chainId });
      if (method === 'eth_blockNumber') return response({ result: '0x100' });
      if (method === 'eth_getCode') return response({ result: '0x60006000' });
      if (method === 'eth_getLogs') {
        return response({
          result: includeLaunchLog
            ? [{ address: FACTORY, topics: [V1_LAUNCH_TOPIC, TOKEN_TOPIC] }]
            : [],
        });
      }
      if (method === 'eth_call') {
        const selector = params[0].data;
        if (selector === '0x06fdde03') return response({ result: abiString('Pons') });
        if (selector === '0x95d89b41') return response({ result: abiString('PONS') });
        if (selector === '0x313ce567') return response({ result: `0x${BigInt(tokenDecimals).toString(16).padStart(64, '0')}` });
      }
      return response({ error: { message: `Unexpected method ${method}` } });
    }
    if (url === 'https://rpc.arithmos.fun') {
      const request = JSON.parse(options.body);
      const { method, params } = request;
      if (method === 'eth_chainId') return response({ result: arithmosChainId });
      if (method === 'eth_getCode') return response({ result: '0x60006000' });
      if (method === 'eth_call') {
        const [call] = params;
        const selector = call.data.slice(0, 10);
        if (call.to.toLowerCase() === ARITHMOS_FACTORY.toLowerCase()) {
          if (selector === '0x7b163bd9') return response({ result: MARKET_ID });
          if (selector === '0xeeda379a') return response({
            result: existingMarket ? `0x${ARITHMOS_MARKET_TOKEN.slice(2).padStart(64, '0')}` : `0x${'0'.repeat(64)}`,
          });
        }
        if (call.to.toLowerCase() === ARITHMOS_MARKET_TOKEN.toLowerCase()) {
          if (selector === '0x5f8aaa69') return response({ result: `0x${marketSourceToken.slice(2).padStart(64, '0')}` });
          if (selector === '0x6ed71ede') return response({ result: MARKET_ID });
          if (selector === '0x06fdde03') return response({ result: abiString('Pons') });
          if (selector === '0x95d89b41') return response({ result: abiString('PONS') });
          if (selector === '0x313ce567') return response({ result: `0x${'0'.repeat(63)}12` });
        }
      }
      return response({ error: { message: `Unexpected Arithmos method ${method}` } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
}

test('verifies the exact Pons listing and Robinhood launch before returning DEX metadata', async () => {
  const result = await lookupPonsMarket(TOKEN, { fetchImpl: createFetch(), env: {} });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'eligible');
  assert.equal(result.payload.candidate.address, TOKEN);
  assert.equal(result.payload.candidate.ponsVersion, 'Pons V1');
  assert.equal(result.payload.candidate.listingHash, keccak256(encodeAbiParameters(
    [
      { type: 'address' },
      { type: 'address' },
      { type: 'uint8' },
      { type: 'uint256' },
      { type: 'bytes32' },
      { type: 'bytes32' },
      { type: 'uint8' },
    ],
    [
      TOKEN,
      FACTORY,
      1,
      10n,
      keccak256(toBytes('Pons')),
      keccak256(toBytes('PONS')),
      18,
    ],
  )));
  assert.equal(result.payload.candidate.priceUsd, 12.349);
  assert.equal(result.payload.candidate.priceSource, 'DEX Screener');
  assert.equal(result.payload.candidate.marketFactoryStatus, 'not-configured');
});

test('does not accept a Pons API item without its matching on-chain launch event', async () => {
  const result = await lookupPonsMarket(TOKEN, { fetchImpl: createFetch({ includeLaunchLog: false }), env: {} });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'unsupported');
  assert.match(result.payload.message, /launch event/i);
});

test('rejects Pons listings that claim an undocumented launch factory', async () => {
  const result = await lookupPonsMarket(TOKEN, {
    fetchImpl: createFetch({ listingFactory: '0x050e5c224466e2d377a7e555e139d51268239b39' }),
    env: {},
  });

  assert.equal(result.payload.status, 'unsupported');
  assert.match(result.payload.message, /documented PonsFamily factory/i);
});

test('fails closed when the public RPC is not on Robinhood Chain', async () => {
  const result = await lookupPonsMarket(TOKEN, { fetchImpl: createFetch({ chainId: '0x1' }), env: {} });

  assert.equal(result.statusCode, 503);
  assert.equal(result.payload.status, 'unavailable');
  assert.match(result.payload.message, /chain ID/i);
});

test('does not treat a symbol match as an exact contract-address listing', async () => {
  const result = await lookupPonsMarket(TOKEN, {
    fetchImpl: createFetch({ listingAddress: '0x0000000000000000000000000000000000000001' }),
    env: {},
  });

  assert.equal(result.statusCode, 404);
  assert.equal(result.payload.status, 'not-listed');
});

test('rejects unsupported token precision rather than implying 1:1 compatibility', async () => {
  const result = await lookupPonsMarket(TOKEN, {
    fetchImpl: createFetch({ tokenDecimals: 6 }),
    env: {},
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'unsupported');
  assert.match(result.payload.message, /18-decimal/i);
});

test('verifies the Arithmos factory mapping and routes an exact existing market without creating a duplicate', async () => {
  const result = await lookupPonsMarket(TOKEN, {
    fetchImpl: createFetch({ existingMarket: true }),
    env: { ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: ARITHMOS_FACTORY },
  });

  assert.equal(result.payload.status, 'eligible');
  assert.equal(result.payload.candidate.marketFactoryStatus, 'market-exists');
  assert.equal(result.payload.candidate.marketTokenAddress, ARITHMOS_MARKET_TOKEN);
});

test('reports a verified factory with no existing source market separately from an unverified factory', async () => {
  const result = await lookupPonsMarket(TOKEN, {
    fetchImpl: createFetch(),
    env: { ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: ARITHMOS_FACTORY },
  });

  assert.equal(result.payload.candidate.marketFactoryStatus, 'ready-to-create');
});

test('does not route a market whose Arithmos token points to a different Robinhood CA', async () => {
  const result = await lookupPonsMarket(TOKEN, {
    fetchImpl: createFetch({ existingMarket: true, marketSourceToken: '0x0000000000000000000000000000000000000001' }),
    env: { ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS: ARITHMOS_FACTORY },
  });

  assert.equal(result.payload.candidate.marketFactoryStatus, 'market-mismatch');
});
