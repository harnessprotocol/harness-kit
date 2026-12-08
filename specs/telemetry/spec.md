# Anonymous usage telemetry

**Workflow:** Requirements-First. **Status:** Approved 2026-12-07.
**Related:** [design.md](design.md). Independent of the registry-refresh PR; branches from `main`.

## Why

harness-kit is open source and has no usage data. John cannot tell whether anyone runs it, which version they run, or whether they use the CLI or the desktop app. This adds one small, anonymous, opt-out signal so he can answer those three questions, and nothing else.

## Decisions (John, 2026-12-07)

1. **Own endpoint on Cloudflare.** The ingest route lives in `functions/` beside `feedback.ts`. No third-party analytics vendor, no shipped vendor key.
2. **Opt-out with a first-run notice.** On by default, disclosed before the first event is sent.
3. **First metric: active installs and version spread**, split by CLI and desktop.

## Derived calls (mine, correct any)

- C1. v1 sends one event type, `active`, at most once per UTC day per install. Feature, command and surface usage are out of scope for v1. The schema carries a version so fields can be added later with a doc change.
- C2. Storage is D1, not Analytics Engine: SQL for reports, a unique key per install per day, and a plain `DELETE` for retention.
- C3. The telemetry install ID is new and random. It is not the existing desktop `installationId()` (portability snapshots), so the two can never be joined.
- C4. No Rust changes. The desktop sends from the webview; the existing CSP already allows `https:`.
- C5. Claude Code plugins and skills never send telemetry (see Skill Safety in `CLAUDE.md`).
- C6. No deletion endpoint in v1. Data is keyed by a random ID with no link to a person; `harness-kit telemetry reset` issues a new ID and rows expire after 400 days.

## Acceptance criteria

### What is sent

- [ ] AC-1: THE SYSTEM SHALL send exactly these fields and no others: `v` (schema version, integer), `id` (random UUID v4), `app` (`cli` or `desktop`), `version` (semver string), `os` (`darwin`, `linux`, `win32` or `other`), `arch` (`x64`, `arm64` or `other`).
- [ ] AC-2: THE SYSTEM SHALL NEVER send file paths, usernames, hostnames, harness or config contents, MCP server names, env values, command arguments, plugin names, repo names, error text or any free-form string.
- [ ] AC-3: WHEN a client has already sent an `active` event for the current UTC day THE SYSTEM SHALL NOT send another that day.
- [ ] AC-4: THE SYSTEM SHALL generate the install ID once with a cryptographic random source, store it locally, and never derive it from hardware, user or network data.

### Consent and opt-out

- [ ] AC-5: WHEN telemetry is enabled and no notice has been shown on this install THE SYSTEM SHALL show the notice first and record that it was shown, and SHALL send no event before then.
- [ ] AC-6: THE CLI notice SHALL go to stderr, name what is sent in one line, name the variable and command that turn it off, and link the published event list.
- [ ] AC-7: THE desktop notice SHALL appear on first launch as a dismissible banner with a "Turn off" button and a link to the published event list.
- [ ] AC-8: WHEN `DO_NOT_TRACK` is `1` or `true` (case-insensitive) THE SYSTEM SHALL send nothing and SHALL NOT create an install ID.
- [ ] AC-9: WHEN `HARNESS_TELEMETRY` is `0`, `false` or `off` THE SYSTEM SHALL send nothing and SHALL NOT create an install ID.
- [ ] AC-10: WHEN the `CI` environment variable is set, or the run is a test run, or the build is not a release build THE SYSTEM SHALL send nothing.
- [ ] AC-11: WHEN the user runs `harness-kit telemetry off` or turns the desktop setting off THE SYSTEM SHALL persist the choice, send nothing afterwards, and keep honoring it across upgrades.
- [ ] AC-12: THE CLI SHALL provide `telemetry status` (enabled or not, and why; the install ID if one exists), `telemetry on`, `telemetry off` and `telemetry reset` (new ID, same on/off choice).
- [ ] AC-13: THE desktop Settings SHALL show a telemetry toggle that reflects the same precedence as the CLI: an environment opt-out shows as off and locked, with the reason.

### Client behavior

- [ ] AC-14: WHEN sending fails, times out or the network is offline THE SYSTEM SHALL drop the event silently, SHALL NOT retry or queue it, and SHALL NOT print an error or change an exit code.
- [ ] AC-15: THE CLI SHALL NOT delay command exit by more than 1.5 seconds for telemetry, and SHALL NOT send for `--help`, `--version` or a command that exits on a usage error.
- [ ] AC-16: THE desktop SHALL send in the background after launch and SHALL NOT block rendering.

### Server

- [ ] AC-17: WHEN the ingest route receives a body with a missing field, an unknown field, a value outside the allowed set, or a body over 512 bytes THE SYSTEM SHALL answer 400 and store nothing.
- [ ] AC-18: THE ingest route SHALL NOT store, log or forward the client IP, the user agent or any request header. It MAY read `CF-Connecting-IP` in memory for rate limiting only.
- [ ] AC-19: WHEN a client exceeds 60 requests per hour from one IP THE SYSTEM SHALL answer 429.
- [ ] AC-20: WHEN the same `id`, `app` and UTC day arrive twice THE SYSTEM SHALL keep one row and answer 204 both times.
- [ ] AC-21: THE SYSTEM SHALL delete rows older than 400 days, on a schedule.
- [ ] AC-22: WHEN the database is unavailable THE ingest route SHALL answer 503 and the client SHALL treat it as AC-14.

### Transparency and reporting

- [ ] AC-23: THE repo SHALL publish the exact event fields, the opt-out methods and the retention period in the website docs (page "Telemetry") and mirror the fields in the CLI's `telemetry status` output.
- [ ] AC-24: A contract test SHALL fail WHEN the client's event builder and the server's validator disagree on fields or allowed values, or WHEN the published field list drifts from the builder.
- [ ] AC-25: THE repo SHALL include a documented report script that prints daily, weekly and monthly active installs, version share and CLI vs desktop split, run with the maintainer's own Cloudflare login.

## Unchanged behavior

- WHEN any harness-kit command runs with telemetry off or failing THE SYSTEM SHALL CONTINUE TO behave and exit exactly as before.
- THE desktop `installationId()` SHALL CONTINUE TO tag portability snapshots and SHALL NOT be sent.
- `functions/feedback.ts` SHALL CONTINUE TO work unchanged.

## Boundaries

**Always**
- Check opt-out signals before reading or creating any telemetry state.
- Validate with an allowlist, not a denylist.
- Keep the published field list and the code in step (AC-24).

**Ask first**
- Adding any field or event type (needs a doc change and John's approval).
- Any Rust change under `apps/desktop/src-tauri`.
- Creating the Cloudflare D1 database, its binding or its cron trigger. John runs these with his own login.
- Sending from plugins, skills or hooks.

**Never**
- Commit secrets, API tokens, Cloudflare account IDs or whole token-shaped fixtures (use `fakeSecret`).
- Store or log IPs, user agents or any identifier other than the random install ID.
- Reuse the portability `installationId()` or any machine identifier as the telemetry ID.
- Collect paths, names, MCP servers, config contents or error text.
- Send before the notice has been shown, or when an opt-out signal is present.
- Run a Cloudflare or vendor login flow on John's behalf.

## Six-area check

- **Commands:** `pnpm --filter @harness-kit/core test`, `pnpm --filter @harness-kit/cli test`, `pnpm --filter harness-kit-desktop test`, `pnpm build`, report: `pnpm telemetry:report`.
- **Testing:** unit tests for opt-out precedence, ID creation, daily gating, the event builder and the validator; handler tests with a fake D1; the AC-24 contract test; a CLI test that no network call happens under each opt-out.
- **Project structure:** `packages/core/src/telemetry/`, `apps/cli/src/commands/telemetry.ts`, `apps/desktop/src/lib/telemetry.ts` plus a Settings row, `functions/t.ts`, `functions/migrations/`, `scripts/telemetry-report.mjs`, website docs page.
- **Code style:** existing TypeScript conventions, hand-rolled validation (the desktop CSP forbids eval-based validators).
- **Git workflow:** feature branch, conventional commits, one PR, no plans committed, no push without asking.
- **Boundaries:** above.
