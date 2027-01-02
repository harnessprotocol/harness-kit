// Public shapes of the read API. Everything stored is treated as untrusted text: strings are
// clamped, unknown fields are dropped, and the scanner's code_snippet and error never leave.
import { CONTENT_TYPES, type Access, type Contents, type ItemFacts } from "../facts.js";
import { licenseAllowsExcerpt } from "../licenses.js";
import { TOPIC_TAGS } from "../topics.js";
import { scanStatusOf } from "../signing.js";
import type { ScanStatus } from "../signing.js";
import type { Item, ItemKind, ScanRecord, Version } from "../types.js";

export const MAX_FINDINGS = 100;
/** Sources listed per item; `sourcesTotal` gives the full count when there are more. */
export const MAX_SOURCES = 100;
const MAX_MESSAGE = 500;
const MAX_FILE_PATH = 300;
const MAX_NOTE = 300;
const MAX_LABEL = 100;

const LABELS: Record<ScanStatus, string> = {
  "no-findings": "No findings",
  warnings: "Warnings",
  critical: "Critical findings",
  "not-scanned": "Not scanned",
};

export interface ItemSummary {
  id: string;
  kind: ItemKind;
  name: string;
  description: string;
  repo?: string;
  sources: string[];
  sourcesTotal?: number;
  stars?: number;
  firstSeen: string;
  lastActivity?: string;
  scanLabel: string;
  scanStatus: ScanStatus;
  license?: string;
  excerpt?: string;
  image?: string;
  /** Who the picture is from and under what license; present with `image`. */
  imageCredit?: { repo: string; license: string; licenseUrl: string };
  tags: string[];
  /** How many items share these installed files, on the listed one. */
  copies?: number;
}

export interface ScanFinding {
  id: string;
  severity: string;
  category: string;
  message: string;
  file_path?: string;
  line_number?: number;
  recommendation?: string;
}

export interface ScanView {
  label: string;
  status: ScanStatus;
  criticalCount: number;
  warningCount: number;
  scannedFiles: number;
  totalFiles: number;
  findings: ScanFinding[];
  findingsTruncated?: true;
  note?: string;
}

const clamp = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** A stored label is shown unless it is empty or claims a result in the words the API never uses. */
function labelFor(stored: string | undefined, status: ScanStatus): string {
  const label = (stored ?? "").trim().slice(0, MAX_LABEL);
  return label === "" || /passed|safe/i.test(label) ? LABELS[status] : label;
}

export function statusOf(rawStatus: string | undefined): ScanStatus {
  return (rawStatus === undefined ? undefined : scanStatusOf(rawStatus)) ?? "not-scanned";
}

export function summarize(item: Item, scan?: { label: string; status: string }): ItemSummary {
  const scanStatus = statusOf(scan?.status);
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    description: item.description,
    ...(item.repo !== undefined ? { repo: item.repo } : {}),
    sources: item.sources.slice(0, MAX_SOURCES),
    ...(item.sources.length > MAX_SOURCES ? { sourcesTotal: item.sources.length } : {}),
    ...(item.stars !== undefined ? { stars: item.stars } : {}),
    firstSeen: item.firstSeen,
    ...(item.lastActivity !== undefined ? { lastActivity: item.lastActivity } : {}),
    scanLabel: labelFor(scan?.label, scanStatus),
    scanStatus,
    ...(item.license !== undefined ? { license: item.license } : {}),
    ...(licenseAllowsExcerpt(item.license) && item.excerpt ? { excerpt: item.excerpt } : {}),
    ...(item.cover && item.status === "active" && licenseAllowsExcerpt(item.license)
      ? { image: item.cover.url, imageCredit: { repo: item.cover.repo, license: item.cover.license, licenseUrl: item.cover.licenseUrl } }
      : {}),
    tags: (item.tags ?? []).filter((t) => TOPIC_TAGS.has(t)),
    ...(item.copies !== undefined ? { copies: item.copies } : {}),
  };
}

function finding(raw: unknown): ScanFinding | null {
  if (typeof raw !== "object" || raw === null) return null;
  const f = raw as Record<string, unknown>;
  return {
    id: clamp(f.id, 100),
    severity: clamp(f.severity, 50),
    category: clamp(f.category, 50),
    message: clamp(f.message, MAX_MESSAGE),
    ...(typeof f.file_path === "string" ? { file_path: f.file_path.slice(0, MAX_FILE_PATH) } : {}),
    ...(typeof f.line_number === "number" && Number.isSafeInteger(f.line_number) ? { line_number: f.line_number } : {}),
    ...(typeof f.recommendation === "string" ? { recommendation: f.recommendation.slice(0, MAX_MESSAGE) } : {}),
  };
}

/** Worst first, so the cut at MAX_FINDINGS drops notes before it drops warnings. */
function severityRank(raw: unknown): number {
  const severity = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).severity : undefined;
  return severity === "critical" ? 0 : severity === "warning" ? 1 : 2;
}

export function scanView(record: ScanRecord | null): ScanView {
  const report = (typeof record?.report === "object" && record.report !== null ? record.report : {}) as unknown as Record<string, unknown>;
  const status = record ? statusOf(typeof report.scan_status === "string" ? report.scan_status : undefined) : "not-scanned";
  const all = Array.isArray(report.findings) ? report.findings : [];
  const findings = [...all].sort((a, b) => severityRank(a) - severityRank(b)).slice(0, MAX_FINDINGS).map(finding).filter((f): f is ScanFinding => f !== null);
  const note = status === "not-scanned" && typeof report.error === "string" ? report.error.slice(0, MAX_NOTE) : undefined;
  return {
    label: labelFor(record?.label, status),
    status,
    criticalCount: count(report.critical_count),
    warningCount: count(report.warning_count),
    scannedFiles: count(report.scanned_files),
    totalFiles: count(report.total_files),
    findings,
    ...(all.length > MAX_FINDINGS ? { findingsTruncated: true as const } : {}),
    ...(note ? { note } : {}),
  };
}

/** Why an item has no version to scan. The stored reason can quote a path, so only its class leaves. */
export function skipView(item: Item): "too-large" | "link" | "no-package" | null {
  const reason = item.lastSkip?.reason ?? "";
  if (reason.startsWith("cap:")) return "too-large";
  // npm has no such version, or its archive does not match the hash npm publishes for it.
  if (reason === "pkg:missing" || reason === "pkg:hash") return "no-package";
  return /^(symlink|hardlink):/.test(reason) ? "link" : null;
}

const ACCESS: readonly string[] = ["found", "none-found", "unknown"];
const access = (value: unknown): Access => (typeof value === "string" && ACCESS.includes(value) ? (value as Access) : "unknown");
const estimate = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

/** Stored contents, each count checked; null for a version scanned before they were recorded. */
function contentsView(stored: Record<string, unknown> | undefined): Contents | null {
  if (!stored || typeof stored !== "object") return null;
  return Object.fromEntries(CONTENT_TYPES.map((t) => [t, estimate(stored[t])])) as unknown as Contents;
}

/** The stored facts of a version, or null for one scanned before they were recorded. */
export function factsView(record: ScanRecord | null): ItemFacts | null {
  const facts = (record?.report as { facts?: { context?: Record<string, unknown>; access?: Record<string, unknown>; contents?: Record<string, unknown> } } | undefined)?.facts;
  if (!facts?.context || !facts.access) return null;
  const names = Array.isArray(facts.access.envNames) ? facts.access.envNames : [];
  return {
    context: {
      startTokens: estimate(facts.context.startTokens),
      useTokens: estimate(facts.context.useTokens),
      mcp: facts.context.mcp === true,
    },
    access: {
      shell: access(facts.access.shell),
      network: access(facts.access.network),
      files: access(facts.access.files),
      env: access(facts.access.env),
      envNames: names.filter((n): n is string => typeof n === "string" && /^[A-Z_][A-Z0-9_]{1,63}$/.test(n)).slice(0, 20),
    },
    contents: contentsView(facts.contents),
  };
}

export function currentView(v: Version): { digest: string; commit?: string; files: number; installedDigest: string } {
  return { digest: v.digest, ...(v.commit !== undefined ? { commit: v.commit } : {}), files: v.files, installedDigest: v.installedDigest };
}
