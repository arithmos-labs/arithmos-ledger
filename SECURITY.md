# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Include the affected file or page, the steps to reproduce, and the impact you expect.

We will acknowledge the report, keep you updated while we investigate, and credit you when the fix is published unless you prefer to stay anonymous.

## Scope

- Ledger key handling in the browser: key generation, encryption, backup and restore (`src/lib/ml-dsa-credential.mjs`, `src/lib/user-ledger-client.ts`)
- Transaction and authorization flows in the app (`src/lib/`, `src/pages/`)
- The app server and its API routes (`server.mjs`, `server/`)

Smart contracts, the relayer, the attestors, and the authorization service are outside this repository.
