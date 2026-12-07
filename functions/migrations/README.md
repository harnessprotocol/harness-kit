# Telemetry D1 setup

`POST /t` (`functions/t.ts`) writes to a D1 database bound as `TELEMETRY_DB`. There is no root `wrangler.toml`, so the binding lives in the Pages project, not in the repo.

One-time setup, run by the project owner:

1. Create the database:

   ```bash
   wrangler d1 create harness-kit-telemetry
   ```

2. Apply the schema to the remote database:

   ```bash
   wrangler d1 execute harness-kit-telemetry --remote --file functions/migrations/0001_active.sql
   ```

3. In the Cloudflare dashboard, open the Pages project, then Settings, Bindings, and add a D1 binding. Variable name `TELEMETRY_DB`, database `harness-kit-telemetry`. Add it for Production (and Preview if wanted), then redeploy.

Until the binding exists, `POST /t` returns 503 and clients ignore it.
