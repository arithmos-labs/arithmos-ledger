import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

import { lookupPonsMarket } from './server/market-api.mjs';
import { getMarketDepositStatus } from './server/market-deposit-status-api.mjs';
import { getMarketBackingPositions } from './server/market-backing-positions-api.mjs';
import { getMarketFeeClaimStatus } from './server/market-fee-claim-status-api.mjs';
import { getMarketUserActionStatus } from './server/market-user-action-status-api.mjs';
import { requestActionAuthorization } from './server/action-auth-api.mjs';
import { getMarketDirectory } from './server/market-directory-api.mjs';
import { getMarketPortfolio } from './server/market-portfolio-api.mjs';
import { getMarketReadiness } from './server/market-readiness-api.mjs';
import {
  getMarketRegistrationAttestations,
  relayNativeFaucetClaim,
  relayUserAction,
  relayUserLedgerSetup,
} from './server/user-ledger-api.mjs';

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

if (!basePath) {
  throw new Error(
    'BASE_PATH environment variable is required but was not provided.',
  );
}

function marketApiPlugin(): Plugin {
  return {
    name: 'arithmos-market-api',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        if (url.pathname === '/market-api/deposit-status') {
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET to check a deposit.' }));
            return;
          }
          const result = await getMarketDepositStatus({
            transactionHash: url.searchParams.get('transactionHash') ?? undefined,
            owner: url.searchParams.get('owner') ?? undefined,
          });
          response.statusCode = result.statusCode;
          response.setHeader('cache-control', 'no-store');
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.setHeader('x-content-type-options', 'nosniff');
          response.end(JSON.stringify(result.payload));
          return;
        }
        if (url.pathname === '/market-api/backing-positions') {
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for backing positions.' }));
            return;
          }
          const result = await getMarketBackingPositions({
            owner: url.searchParams.get('owner') ?? undefined,
          });
          response.statusCode = result.statusCode;
          response.setHeader('cache-control', 'no-store');
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.setHeader('x-content-type-options', 'nosniff');
          response.end(JSON.stringify(result.payload));
          return;
        }
        if (url.pathname === '/market-api/fee-claim-status') {
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for fee-claim status.' }));
            return;
          }
          const result = await getMarketFeeClaimStatus({
            transactionHash: url.searchParams.get('transactionHash') ?? undefined,
            owner: url.searchParams.get('owner') ?? undefined,
          });
          response.statusCode = result.statusCode;
          response.setHeader('cache-control', 'no-store');
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.setHeader('x-content-type-options', 'nosniff');
          response.end(JSON.stringify(result.payload));
          return;
        }
        if (url.pathname === '/market-api/user-action-status') {
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for UserVault action status.' }));
            return;
          }
          const result = await getMarketUserActionStatus({
            transactionHash: url.searchParams.get('transactionHash') ?? undefined,
            owner: url.searchParams.get('owner') ?? undefined,
          });
          response.statusCode = result.statusCode;
          response.setHeader('cache-control', 'no-store');
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.setHeader('x-content-type-options', 'nosniff');
          response.end(JSON.stringify(result.payload));
          return;
        }
        if ([
          '/market-api/user-ledger',
          '/market-api/faucet/claim',
          '/market-api/market-registration-attestations',
          '/market-api/user-action',
          '/market-api/action-authorization',
        ].includes(url.pathname)) {
          if (request.method !== 'POST') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use POST to create a User Ledger.' }));
            return;
          }
          try {
            if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
              response.statusCode = 415;
              response.setHeader('content-type', 'application/json; charset=utf-8');
              response.end(JSON.stringify({ status: 'invalid', error: 'Content-Type must be application/json.' }));
              return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of request) {
              size += chunk.length;
              if (size > 16 * 1024) {
                response.statusCode = 413;
                response.setHeader('content-type', 'application/json; charset=utf-8');
                response.end(JSON.stringify({ status: 'invalid', error: 'Request body is too large.' }));
                return;
              }
              chunks.push(Buffer.from(chunk));
            }
            let body: unknown;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              response.statusCode = 400;
              response.setHeader('content-type', 'application/json; charset=utf-8');
              response.end(JSON.stringify({ status: 'invalid', error: 'Request body must be valid JSON.' }));
              return;
            }
            const result = url.pathname === '/market-api/user-ledger'
              ? await relayUserLedgerSetup({ body })
              : url.pathname === '/market-api/faucet/claim'
                ? await relayNativeFaucetClaim({ body })
                : url.pathname === '/market-api/market-registration-attestations'
                  ? await getMarketRegistrationAttestations({ body })
                  : url.pathname === '/market-api/user-action'
                    ? await relayUserAction({ body })
                    : await requestActionAuthorization({ body });
            response.statusCode = result.statusCode;
            response.setHeader('cache-control', 'no-store');
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.setHeader('x-content-type-options', 'nosniff');
            response.end(JSON.stringify(result.payload));
          } catch {
            response.statusCode = 400;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'invalid', error: 'Unable to process User Ledger request.' }));
          }
          return;
        }
        if (url.pathname === '/market-api/markets') {
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for the market directory.' }));
            return;
          }
          try {
            const result = await getMarketDirectory({
              cursor: url.searchParams.get('cursor') ?? undefined,
              limit: url.searchParams.get('limit') ?? undefined,
            });
            response.statusCode = result.statusCode;
            response.setHeader('cache-control', 'no-store');
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.setHeader('x-content-type-options', 'nosniff');
            response.end(JSON.stringify(result.payload));
          } catch {
            response.statusCode = 503;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'unavailable', items: [], nextCursor: null }));
          }
          return;
        }
        if (url.pathname === '/market-api/portfolio') {
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for portfolio balances.' }));
            return;
          }
          try {
            const result = await getMarketPortfolio({
              owner: url.searchParams.get('owner') ?? '',
              cursor: url.searchParams.get('cursor') ?? undefined,
              limit: url.searchParams.get('limit') ?? undefined,
            });
            response.statusCode = result.statusCode;
            response.setHeader('cache-control', 'no-store');
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.setHeader('x-content-type-options', 'nosniff');
            response.end(JSON.stringify(result.payload));
          } catch {
            response.statusCode = 503;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'unavailable', items: [], nextCursor: null }));
          }
          return;
        }
        if (url.pathname !== '/market-api/factory/lookup') {
          if (url.pathname !== '/market-api/readiness') {
            next();
            return;
          }
          if (request.method !== 'GET') {
            response.statusCode = 405;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for readiness.' }));
            return;
          }
          try {
            const result = await getMarketReadiness({ owner: url.searchParams.get('owner') ?? '' });
            response.statusCode = 200;
            response.setHeader('cache-control', 'no-store');
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.setHeader('x-content-type-options', 'nosniff');
            response.end(JSON.stringify(result));
          } catch {
            response.statusCode = 503;
            response.setHeader('content-type', 'application/json; charset=utf-8');
            response.end(JSON.stringify({ status: 'unavailable', writesEnabled: false }));
          }
          return;
        }
        if (request.method !== 'GET') {
          response.statusCode = 405;
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.end(JSON.stringify({ status: 'method-not-allowed', message: 'Use GET for market lookup.' }));
          return;
        }
        try {
          const result = await lookupPonsMarket(url.searchParams.get('address'));
          response.statusCode = result.statusCode;
          response.setHeader('cache-control', 'no-store');
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.setHeader('x-content-type-options', 'nosniff');
          response.end(JSON.stringify(result.payload));
        } catch {
          response.statusCode = 503;
          response.setHeader('content-type', 'application/json; charset=utf-8');
          response.end(JSON.stringify({ status: 'unavailable', message: 'Market lookup is temporarily unavailable.' }));
        }
      });
    },
  };
}

export default defineConfig({
  base: basePath,
  define: {
    // Reown Project IDs are public client identifiers; never pass private API credentials here.
    'import.meta.env.VITE_REOWN_PROJECT_ID': JSON.stringify(process.env.REOWN_PROJECT_ID ?? ''),
  },
  plugins: [
    marketApiPlugin(),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    proxy: {
      '/explorer-preview': {
        target: 'http://127.0.0.1:8099',
        changeOrigin: true,
        rewrite: (requestPath) => requestPath.replace(/^\/explorer-preview/, '') || '/',
      },
    },
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
