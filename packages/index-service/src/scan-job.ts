import { fileDigest, MEASURED_RULES, scanDirectory, scanLabel, skillDirectoryDigest } from "@harness-kit/core";
import type { SecurityReport } from "@harness-kit/shared";
import { ArchiveFs } from "./archive-fs.js";
import { INDEX_CAPS, MAX_TEXT_BYTES, extractArchive } from "./archive.js";
import type { BlobStore } from "./blobs.js";
import { checkDependencies, type DependencyReport } from "./deps.js";
import { drift, inventory, type Drift, type Inventory } from "./drift.js";
import { itemFacts } from "./facts.js";
import type { IndexRepository } from "./repository.js";
import type { ScanJob } from "./types.js";
import { cleanDeep, cleanText } from "./text.js";

const MANIFEST = ".claude-plugin/plugin.json";
const MAX_ERROR_CHARS = 500;
/** Findings stored per severity. A file listing many addresses gives one finding for each. */
const MAX_FINDINGS = 5000;

export interface ScanJobDeps {
  repo: IndexRepository;
  blobs: BlobStore;
  maxJobs: number;
  /** Per-job limit in milliseconds. Default 60 seconds. */
  jobTimeoutMs?: number;
  /** Used for advisory lookups. Without it dependencies are recorded as not checked. */
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
}

type StoredReport = SecurityReport & { inventory?: Inventory; dependencies?: DependencyReport; drift?: Drift };

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return cleanText(text).slice(0, MAX_ERROR_CHARS);
}

function notScanned(error: string): SecurityReport {
  return {
    plugin_name: "unknown",
    plugin_version: "0.0.0",
    scan_date: new Date().toISOString(),
    scan_status: "not_scanned",
    findings: [],
    permissions: { network_access: false, file_writes: false, env_var_reads: [], external_urls: [], filesystem_patterns: [] },
    critical_count: 0,
    warning_count: 0,
    info_count: 0,
    scanned_files: 0,
    total_files: 0,
    permissions_known: false,
    error,
  } as SecurityReport;
}

/** A storage read that threw (not "missing"): transient, so the job is left for a retry. */
class StorageError extends Error {}

const MAX_ATTEMPTS = 3;
const DEFAULT_JOB_TIMEOUT_MS = 60_000;

async function scanOne(job: ScanJob, deps: ScanJobDeps, signal: AbortSignal): Promise<SecurityReport> {
  const { blobs, repo } = deps;
  let archive: Uint8Array | null;
  try {
    archive = await blobs.get(job.archiveKey);
  } catch (error) {
    throw new StorageError(errorText(error));
  }
  if (!archive) throw new Error(`archive blob missing: ${job.archiveKey}`);
  const extracted = await extractArchive(archive, INDEX_CAPS);
  if (!extracted.ok) throw new Error(`archive unreadable: ${extracted.reason}`);
  // The crawler is not trusted to have stored the archive it claims: recompute the folder
  // digest the way crawl/items.ts planItem does (root-relative paths, every file) and scan
  // only an archive whose content is the version being labelled.
  const actual = skillDirectoryDigest(extracted.files.map((f) => ({ path: f.path, digest: fileDigest(f.bytes) })));
  if (actual !== job.digest) throw new Error("archive folder digest does not match the queued version digest");
  // The scanner role cannot read items, so the kind comes from the content: a plugin
  // manifest makes it a plugin, anything else is scanned as a skill folder.
  const kind = extracted.files.some((f) => f.path === MANIFEST) ? "plugin" : "skill";
  const fs = new ArchiveFs(extracted.files);
  const report = await scanDirectory({
    dir: fs.root, fs, kind,
    measuredRules: MEASURED_RULES,
    maxTextBytes: MAX_TEXT_BYTES,
    maxFindings: MAX_FINDINGS,
    // Lets the job's timer fire between files, and stops the scan once it has.
    beforeFile: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      signal.throwIfAborted();
    },
  });
  // Stored beside the scan so comparing items needs no archive read (facts.ts).
  // A file too large to read stands in as one NUL, which the facts count as unreadable.
  const facts = itemFacts(extracted.files.map((f) => (f.bytes.byteLength > MAX_TEXT_BYTES ? { path: f.path, bytes: new Uint8Array(1) } : f)));
  const stored: StoredReport & { facts: typeof facts } = { ...report, facts };
  stored.inventory = inventory(extracted.files, stored);
  // Drift is extra: a lookup that fails (the column is not migrated yet) must not cost the scan.
  const earlier = await repo.previousScan(job.itemId, job.digest).catch((error: unknown) => {
    console.error(`drift skipped: ${job.itemId} ${job.digest.slice(0, 12)} ${errorText(error)}`);
    return null;
  });
  const before = (earlier?.report as StoredReport | undefined)?.inventory;
  if (earlier && before) stored.drift = drift(earlier.digest, before, stored.inventory);
  // Half the job's time at most: a slow lookup must leave the scan itself stored.
  const lookup = AbortSignal.timeout(Math.ceil((deps.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS) / 2));
  stored.dependencies = await checkDependencies(extracted.files, deps.fetch, deps.now ?? (() => new Date()), lookup);
  // A failed lookup keeps what an earlier scan of these same files found.
  if (stored.dependencies.status === "not-checked") {
    const own = (await repo.getScan(job.itemId, job.digest))?.report as StoredReport | undefined;
    if (own?.dependencies?.status === "checked" || own?.dependencies?.status === "partial") stored.dependencies = own.dependencies;
  }
  return stored;
}

class JobTimeout extends Error {}

/**
 * Rejects with JobTimeout after `ms`. The scan stops at its next file. A hang inside one file cannot be preempted in this
 * process; it is bounded by the Cloud Run task timeout plus the attempts bound (a job
 * that keeps killing the process is abandoned on its fourth claim).
 */
function withTimeout<T>(start: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const ctl = new AbortController();
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort(new JobTimeout("scan timed out"));
      reject(new JobTimeout("scan timed out"));
    }, ms);
  });
  return Promise.race([start(ctl.signal), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Scans queued archives in memory. A missing or unreadable archive, an archive whose folder
 * digest is not the job's, a scanner throw, a timeout, or a job claimed more than 3 times
 * is recorded as a `not_scanned` result and completed, so one bad archive cannot be
 * retried forever. A storage error is not recorded: the
 * job stays claimed and stale reclaim retries it (the attempts bound ends it). A
 * database error on one job is logged and the run moves on.
 */
export async function runScanJob(deps: ScanJobDeps): Promise<{ scanned: number; failed: number }> {
  const timeoutMs = deps.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  let scanned = 0;
  let failed = 0;
  for (let i = 0; i < deps.maxJobs; i++) {
    const job = await deps.repo.claimScan();
    if (!job) break;
    try {
      let report: SecurityReport;
      if (job.attempts > MAX_ATTEMPTS) {
        report = notScanned(`scan abandoned after ${MAX_ATTEMPTS} attempts`);
        failed++;
      } else {
        try {
          report = await withTimeout((signal) => scanOne(job, deps, signal), timeoutMs);
          scanned++;
        } catch (error) {
          if (error instanceof StorageError) {
            console.error(`scan job left for retry: ${job.itemId} ${job.digest.slice(0, 12)} storage error`);
            continue;
          }
          report = notScanned(errorText(error));
          failed++;
        }
      }
      // Findings quote untrusted file content and paths; jsonb rejects NUL.
      const stored = cleanDeep(report);
      await deps.repo.putScan({ itemId: job.itemId, digest: job.digest, report: stored, label: scanLabel(stored) });
      await deps.repo.completeScan(job.itemId, job.digest);
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      console.error(`scan job failed: ${job.itemId} ${job.digest.slice(0, 12)} ${error instanceof Error ? error.name : "error"}${typeof code === "string" ? ` ${code}` : ""}`);
    }
  }
  return { scanned, failed };
}
