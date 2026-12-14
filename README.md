# Arithmos Ledger

The web app behind [markets.arithmos.fun](https://markets.arithmos.fun). It lets you shield tokens from any active EVM chain into one Arithmos Ledger, and authorize every transfer and unshield with a post-quantum **ML-DSA-87** (NIST FIPS 204) key that is created and kept in your browser.

## How the Ledger key works

- **Created in the browser.** When you create your Ledger, a random 32-byte FIPS 204 seed is generated with the browser's crypto API. The ML-DSA-87 key pair is derived from that seed. Nothing about the key is sent to a server.
- **Encrypted at rest.** The seed is stored in the browser encrypted with your Ledger password: scrypt (N = 2^15, r = 8, p = 1) derives a 256-bit key, and AES-GCM encrypts the seed. See `src/lib/ml-dsa-credential.mjs`.
- **Backup.** You save the same encrypted seed as a `.arithm` file (header `ARITHM-LEDGER-1`) or as text starting with `arithm1:`. Both are useless without the password, and the password is useless without the backup.
- **Restore.** On another browser you open the backup with your password. The key is accepted only if its public key hash matches the one registered for your wallet on Arithmos.
- **Registration.** Only the hash of the public key is registered on Arithmos, through two wallet signatures; the relayer pays the gas.
- **Signing.** Each transfer or unshield is signed in the browser with the ML-DSA-87 key. The ML-DSA signature, the public key, and a wallet signature go to the authorization service, which verifies them before the action is relayed.

The code that touches the key lives in `src/lib/ml-dsa-credential.mjs` and `src/lib/user-ledger-client.ts`; the screens are in `src/components/ledger-key-flows.tsx`.

## Repository layout

```
src/            React app (Vite, TypeScript, Tailwind)
  lib/          Key handling, wallet connection, chain and market clients
  components/   Ledger key flows, settings, wallet modals
  pages/        Portfolio, Factory, Markets, Add backing, Ledger transfer, Guide, public Status page
server/         API used by the app: market directory, portfolio, prices, readiness, relay proxies
server.mjs      Production server: static files plus /market-api routes
public/         Static assets, the guide video, and icons
```

## Run locally

Node.js 22 or newer.

```
npm install
PORT=5173 BASE_PATH=/ REOWN_PROJECT_ID=<your Reown project id> npm run dev
```

`REOWN_PROJECT_ID` is a public client identifier from [Reown](https://reown.com) for the wallet connection.

## Build and serve

```
PORT=4173 BASE_PATH=/ REOWN_PROJECT_ID=<id> VITE_MARKETS_BRIDGE_ONLY=true npm run build
ARITHMOS_MARKETS_BRIDGE_ONLY=true PORT=8080 npm start
```

Or with Docker:

```
docker build --build-arg REOWN_PROJECT_ID=<id> -t arithmos-ledger .
docker run -p 8080:8080 arithmos-ledger
```

## Configuration

The server reads its settings from environment variables. Without them the app still loads, and the features that need them report that they are unavailable.

| Variable | Purpose |
| --- | --- |
| `ARITHMOS_RPC_URL` | Arithmos JSON-RPC endpoint (default `https://rpc.arithmos.fun`) |
| `ARITHMOS_SYSTEM` | `B` for the multichain system |
| `ARITHMOS_USER_VAULT_FACTORY_ADDRESS`, `ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS`, `ARITHMOS_BACKING_VAULT_ADDRESS` | Arithmos contract addresses |
| `ARITHMOS_MARKET_RELAYER_URL`, `ARITHMOS_MARKET_USER_API_TOKEN` | Relayer the app forwards Ledger setup and actions to |
| `ARITHMOS_ACTION_AUTH_URL`, `ARITHMOS_ACTION_AUTH_API_TOKEN` | Authorization service that verifies ML-DSA signatures |
| `ARITHMOS_ACTIVATOR_URL` | Chain activation service |
| `DATABASE_URL` | Optional Postgres cache for market data |
| `COINGECKO_API_KEY` or `COINGECKO_PRO_API_KEY` | Optional, raises CoinGecko price limits |

Never put private keys or service tokens in client code; only variables prefixed with `VITE_` reach the browser.

## Tests

```
npm test            # key handling, server API
npm run typecheck
```

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Related

- [arithmos-node](https://github.com/arithmos-labs/arithmos-node): the Besu (QBFT) node and the public RPC gateway

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
