# Linear OAuth broker hand-off

This fork ships no broker and no built-in Linear application. OAuth sign-in requires an operator-run broker because Linear requires an exact pre-registered callback URL, whereas packaged desktop ports vary and self-hosted servers may sit behind a reverse proxy or lack a public inbound address.

## Required Linear application setup

Register a Linear OAuth application with the broker's exact callback URL (scheme, host, path, and port must match):

`https://broker.example.com/v1/oauth/linear/callback`

Deploy the broker before testing the flow.

## Flow

When `OPENCHAMBER_LINEAR_BROKER_URL` or `settings.json` `linearBrokerUrl` names a broker:

1. The server generates OAuth `state`, a PKCE verifier, and a separate claim secret.
2. The broker stores hashes of `state` and the claim secret for 10 minutes.
3. Linear redirects with the authorization code to the broker's public callback.
4. The server polls the broker with `state` and the claim secret.
5. The server exchanges the code using the PKCE verifier and persists the Linear tokens locally.
6. After persistence succeeds, the server acknowledges completion and the broker marks the transaction consumed.

The broker never receives the PKCE verifier, access token, or refresh token. Private Relay is not involved; the server needs outbound HTTPS only.

Without a broker URL or explicit redirect URI, `POST /api/linear/auth/start` returns `400` (`code: 'LINEAR_BROKER_NOT_CONFIGURED'`), and `GET /api/linear/auth/status` returns `signIn: { reason: 'broker-url-missing', setting: 'OPENCHAMBER_LINEAR_BROKER_URL', settingsKey: 'linearBrokerUrl' }`. Connected workspaces and non-OAuth paths keep working.

## Broker contract

- `POST /start`: body `{ state, claimSecret }` → `{ redirectUri }` (must equal `<broker-url>/callback`).
- `GET /callback`: Linear redirect target receiving `code` and `state`.
- `POST /poll`: body `{ state, claimSecret }` → `202` while pending, then `{ status: 'complete', code }` or `{ status: 'failed', error, errorDescription }`.
- `POST /complete`: body `{ state, claimSecret }` → marks the transaction consumed.

## Configuration

- `OPENCHAMBER_LINEAR_BROKER_URL` or `settings.json` `linearBrokerUrl`: selects the broker (no default).
- `OPENCHAMBER_LINEAR_REDIRECT_URI` or `settings.json` `linearRedirectUri`: bypasses the broker and uses the direct callback flow for a custom Linear OAuth application.

## Owning files

- `auth.ts`: broker and redirect configuration.
- `oauth.ts`: PKCE, broker registration/poll/acknowledgement, token exchange.
- `routes.ts`: authorization start and status polling completion.

No broker source ships in this repository.

## Validation

```sh
bunx vitest run \
  packages/web/server/lib/linear/oauth.test.js \
  packages/web/server/lib/linear/auth.test.js \
  packages/web/server/lib/linear/routes.test.js
```
