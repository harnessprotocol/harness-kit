# Index security review: design

Requirements-first: the behaviour is settled, the architecture follows the existing scan job.

## Rollout

1. **Benchmark (SR-1, SR-3).** A command and a labelled set. No change to the index or the site. Its result decides which engine ships and what the caps are.
2. **Engine runs and the review queue (SR-4 to SR-11, SR-14, SR-17, SR-18).** Runs and decisions are stored; nothing is public.
3. **Public surface (SR-12, SR-13, SR-15, SR-16, SR-19).** The label, the security notice page and the detail-page wording. Each is a separate PR.
4. **Upstream blocks (SR-20).** The crawler reads the registry's `status` (deleted entries are unlisted) and asks OSV about each page's npm and PyPI packages in one batch; a `MAL-` advisory blocks the item. The crawler may add blocklist entries (migration 019), never change or remove one.
5. **Wider coverage (SR-21, SR-22).** The rules tier runs on every listed version, oldest first, in parallel tasks. At the trial's median of 10 seconds, about 31,000 skills and plugins is about 86 CPU-hours once, then only new digests. Exact copies share a digest and cost one run. The model pass is unchanged.
6. **MCP packages (SR-23 to SR-27).** In order: fetch and first-pass scan of npm and PyPI packages, queued like plugins; the "Not scanned" reasons on the page; engine output only after its own benchmark (SR-26). Package archives are far larger than skills, so the first run records sizes and how many hit a cap before the caps are set.

Cisco mcp-scanner (Apache-2.0) is a candidate for step 6. Its source-code analysis calls a model, so it would sit in the model pass, not the rules tier. It is untested here.

## How it runs

A new Cloud Run job, `index-review`, in the same image family as `index-scan`, with SkillSpector installed in a Python 3.12 virtualenv pinned to a commit. The Node job claims a queued (item, digest), reads the archive from the blob store, checks the digest the way `scan-job.ts` does, extracts it with the same caps (`archive.ts`) into a temp directory and spawns:

```bash
skillspector scan <dir> --no-llm --format json --output <file>
```

It exits non-zero when it finds high-severity issues, so the job reads the report file, not the exit code. A missing report is `not-reviewed`.

The model pass copies the flagged files and the manifest into a second directory (the trial's `focus` step) and runs the same command with `SKILLSPECTOR_PROVIDER=anthropic` and the key in `ANTHROPIC_API_KEY`. The trial used the `claude_cli` provider on a person's login; the API provider is untested, so the benchmark measures its cost and behaviour first.

Isolation: the engine reads files and never runs them (SR-6). The container has no secrets other than the model key, writes only to a temp directory, and reaches only `osv.dev` (package names) and the model API. The review database role can claim and write review rows and cannot read items, as the scanner role.

## Data

| Table | Holds |
|---|---|
| `review_jobs` | Queue: item, digest, engine, engine version, claim, attempts. Same stale-claim reclaim as `scan_jobs`. |
| `reviews` | One row per run: recommendation, counts by severity, files with high or critical findings, model, model calls, spend, error, run date. |
| `review_decisions` | Item, digest, `ok`, `label <name>` or `block`, reason, who, when. |

Labels are read from the latest label decision and added to `ItemSummary` as `labels`. They are operator metadata and not part of the signed version record. A block is `admin block`, which the signed blocklist already carries; the notice page renders the blocklist entries and their reasons, so a block reason must be written for the public.

## What the trial measured

- Rules only: SkillSpector took 3 seconds to 8 minutes per item, median 10 seconds, over 94 timed runs; Cisco 4 to 30 seconds. The scan job's 60-second limit is too short for the review job.
- Model pass on flagged files: about 15 calls per item. A full 31-file item took about 105 calls. Flagged-files-only is what keeps the cost bounded.
- SkillSpector's recommendation separated the offensive playbooks from ordinary tools only partly; the benchmark, not the trial, decides how far to trust it.
- Cisco skill-scanner reads skills only. Plugins need a wrapper that scans each skill folder, which skips plugin files outside skills.

## Not changed

- The first-pass scanner and its stored report.
- The signed version record, so existing clients verify as before.
- Listing rules from `specs/index-quality`.

## Checks before building

- `website/content/docs/telemetry.md`: nothing about visitors changes, but confirm the page's list of what the index keeps.
- A `terraform apply` for the job, its role and the secret is ask-first (augustino-platform `stacks/harness-index`).
- Reproduce the trial from `side-session-notes/.../scanner-trial-2026-12-15.md` before relying on its figures.
