import { scanDirectory, scanLabel } from "@harness-kit/core";
import type { SecurityReport } from "@harness-kit/shared";
import { ArchiveFs } from "./archive-fs.js";
import { DEFAULT_CAPS, extractArchive } from "./archive.js";
import type { BlobStore } from "./blobs.js";
import type { IndexRepository } from "./repository.js";
import type { ScanJob } from "./types.js";

const MANIFEST = ".claude-plugin/plugin.json";
const MAX_ERROR_CHARS = 500;

export interface ScanJobDeps {
  repo: IndexRepository;
  blobs: BlobStore;
  maxJobs: number;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, MAX_ERROR_CHARS);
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

async function scanOne(job: ScanJob, blobs: BlobStore): Promise<SecurityReport> {
  const archive = await blobs.get(job.archiveKey);
  if (!archive) throw new Error(`archive blob missing: ${job.archiveKey}`);
  const extracted = await extractArchive(archive, DEFAULT_CAPS);
  if (!extracted.ok) throw new Error(`archive unreadable: ${extracted.reason}`);
  // The scanner role cannot read items, so the kind comes from the content: a plugin
  // manifest makes it a plugin, anything else is scanned as a skill folder.
  const kind = extracted.files.some((f) => f.path === MANIFEST) ? "plugin" : "skill";
  const fs = new ArchiveFs(extracted.files);
  return scanDirectory({ dir: fs.root, fs, kind });
}

/**
 * Scans queued archives in memory. A failure of any kind is recorded as a `not_scanned`
 * result and the job is completed, so one bad archive cannot be retried forever.
 */
export async function runScanJob(deps: ScanJobDeps): Promise<{ scanned: number; failed: number }> {
  let scanned = 0;
  let failed = 0;
  for (let i = 0; i < deps.maxJobs; i++) {
    const job = await deps.repo.claimScan();
    if (!job) break;
    let report: SecurityReport;
    try {
      report = await scanOne(job, deps.blobs);
      scanned++;
    } catch (error) {
      report = notScanned(errorText(error));
      failed++;
    }
    await deps.repo.putScan({ itemId: job.itemId, digest: job.digest, report, label: scanLabel(report) });
    await deps.repo.completeScan(job.itemId, job.digest);
  }
  return { scanned, failed };
}
