# ShipGuard

Secure delivery platform: pipeline hardening, approval gate, canary releases and auto-rollback.

## What the backend does
1. CI registers a release (`POST /api/deployments`), which waits for approval.
2. A human approves it on the dashboard, and it starts as a canary at 10% of traffic.
3. The Cloudflare Worker sends traffic and reports requests/errors. Too many errors means automatic rollback.
4. A human advances the canary 10% -> 50% -> 100% (live). The old version becomes the rollback target.
5. Everything is recorded in an audit log and turned into DORA metrics.

## Run locally
    npm install
    ADMIN_TOKEN=pick-a-token SHIPGUARD_API_KEY=pick-a-key npm start
    # open http://localhost:3000 and sign in with your ADMIN_TOKEN
    npm test

Without DATABASE_URL it uses an in-memory database (data is lost on restart).

## API
| Who | Endpoint |
|---|---|
| CI / Worker (`x-api-key`) | `POST /api/deployments`, `GET /api/config/:service`, `POST /api/deployments/:id/metrics` |
| Human (`Authorization: Bearer <ADMIN_TOKEN>`) | `/api/services`, `/api/deployments`, approve / reject / advance / rollback, `/api/metrics/dora`, `/api/audit` |
| Public | `/health`, `/ready`, the dashboard `/` |

## Cloudflare Worker (traffic splitting)
`worker/` is the router that sends a share of visitors to the canary and reports errors.
Set `SHIPGUARD_URL` and `SERVICE_NAME` in `worker/wrangler.toml`, then:

    cd worker
    npx wrangler login
    npx wrangler secret put SHIPGUARD_API_KEY
    npx wrangler deploy

## CI registration
The `register-release` job in `.github/workflows/ci.yml` runs on pushes to main once you add
the repository variables `SHIPGUARD_URL` and `SERVICE_NAME` and the secret `SHIPGUARD_API_KEY`.
