# Telemetry D1 setup

`POST /t` (`functions/t.ts`) writes to a D1 database bound as `TELEMETRY_DB`. There is no root `wrangler.toml`, so the binding lives in the Pages project, not in the repo.

The maintenance scripts (`scripts/telemetry-report.mjs`, `scripts/telemetry-prune.mjs`) and the schema step below go through `scripts/lib/d1.mjs`. It looks up the database id by name with `wrangler d1 list --json`, writes a temporary wrangler config (binding `DB`) to a temp directory, runs `wrangler d1 execute DB --config <tmp>/wrangler.json --remote`, and deletes the config afterwards. The database name comes from env `TELEMETRY_D1_NAME` (default `harness-kit-telemetry`). The scripts store no token; they use your own `wrangler login`.

One-time setup, run by the project owner:

1. Log in and create the database:

   ```bash
   npx wrangler login
   npx wrangler d1 create harness-kit-telemetry
   ```

2. Apply the schema to the remote database:

   ```bash
   node -e "import('./scripts/lib/d1.mjs').then(m => m.d1ExecuteFile('functions/migrations/0001_active.sql'))"
   ```

3. In the Cloudflare dashboard, open the Pages project, then Settings, Bindings, and add a D1 binding. Variable name `TELEMETRY_DB`, database `harness-kit-telemetry`. Add it for Production (and Preview if wanted), then redeploy.

Until the binding exists, `POST /t` returns 503 (or the route may not be deployed at all). Clients ignore any non-2xx response, so nothing breaks, and an event that fails is not retried until the next UTC day.

Ongoing:

- `pnpm telemetry:report` prints DAU (14 days), WAU, MAU, version share and app split. Read only.
- `node scripts/telemetry-prune.mjs` deletes rows older than 400 days. Run monthly.
