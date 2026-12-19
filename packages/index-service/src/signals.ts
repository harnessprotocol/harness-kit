// The security badges (specs/index-security): what an item can reach, what checks found and who
// made it, by fixed rules over stored data. No model call, and nothing public reads them yet.
import { isQuiet } from "./crawl/bar.js";
import { curatedRepo, isVendorName } from "./crawl/curation.js";
import type { IndexRepository } from "./repository.js";
import type { Evidence, Exposure, ItemKind, SecuritySignal, SignalInput, SourceTier } from "./types.js";

type Badge<T> = [tier: T, reason: string];

/** A capability found raises the tier even when others are unknown; "unknown" only rules out none-found. */
function exposure({ scan }: SignalInput): Badge<Exposure> {
  if (!scan || scan.status === "not_scanned") return ["unknown", "not-scanned"];
  const access = scan.access ?? {};
  const declared = scan.declared;
  if (access.shell === "found") return ["runs-commands", "shell-found"];
  if (access.network === "found") return ["network", "network-found"];
  if (declared?.network) return ["network", "network-declared"];
  if (access.files === "found") return ["files", "files-found"];
  if (declared?.files) return ["files", "files-declared"];
  if (access.env === "found") return ["environment", "env-found"];
  if (declared?.env) return ["environment", "env-declared"];
  if (!scan.access) return ["unknown", "no-facts"];
  const all = [access.shell, access.network, access.files, access.env];
  if (!scan.permissionsKnown || all.some((a) => a !== "none-found")) return ["unknown", "not-declared"];
  return ["none-found", "scan"];
}

function evidence({ item, scan, blocked, offers }: SignalInput): Badge<Evidence> {
  if (blocked) return ["blocked", "blocklist"];
  if (scan?.status === "failed") return ["flagged", "critical"];
  if (scan?.status === "warnings") return ["flagged", "warnings"];
  if (scan?.status === "passed") return ["no-findings", "first-pass"];
  if (item.kind === "mcp-server") {
    const install = item.install?.kind === "mcp" ? item.install : undefined;
    if (install?.packages.length) return ["not-scanned", "package-not-scanned"];
    // Only npm and PyPI packages pass validation, so any other the registry lists is unsupported.
    if (offers?.packages) return ["not-scanned", "unsupported-package"];
    if (offers?.remotes || install?.remotes.length) return ["not-scanned", "remote-server"];
    // No count yet: the crawl has not read the entry since counts were stored.
    return ["not-scanned", offers ? "no-package" : "not-read"];
  }
  return ["not-scanned", scan ? "scan-failed" : "not-scanned-yet"];
}

/** Lists and repo health only: stars and repo names set nothing. */
function source({ item, repo }: SignalInput, now: Date): Badge<SourceTier> {
  if (repo?.gone) return ["archived-or-quiet", "gone"];
  if (repo?.archived) return ["archived-or-quiet", "archived"];
  if (repo?.pushedAt !== undefined && isQuiet({ pushedAt: repo.pushedAt }, now)) return ["archived-or-quiet", "quiet"];
  if (item.repo !== undefined && curatedRepo(item.repo) === "show") return ["official", "official-list"];
  if (item.kind === "mcp-server" && isVendorName(item.id.slice("mcp:".length))) return ["known-publisher", "vendor-namespace"];
  if (item.repo !== undefined && !repo?.checked) return ["not-checked", "repo-not-checked"];
  return ["not-curated", "no-list"];
}

export function computeSignal(input: SignalInput, now: Date): SecuritySignal {
  const [exposed, exposedWhy] = exposure(input);
  const [found, foundWhy] = evidence(input);
  const [from, fromWhy] = source(input, now);
  return {
    itemId: input.item.id,
    ...(input.digest !== undefined ? { digest: input.digest } : {}),
    exposure: exposed,
    evidence: found,
    source: from,
    remote: (input.offers?.remotes ?? 0) > 0 || (input.item.install?.kind === "mcp" && input.item.install.remotes.length > 0),
    reasons: [`exposure:${exposedWhy}`, `evidence:${foundWhy}`, `source:${fromWhy}`],
    computedAt: now.toISOString(),
  };
}

export interface SignalReport {
  applied: boolean;
  items: number;
  /** `<kind> <badge> <tier>` to count. */
  tiers: Map<string, number>;
  /** Items a card chip would name a cause on (SEC-21), and each cause; one item can have several. */
  chips: number;
  causes: Record<"critical" | "blocked" | "runs-commands", number>;
  /** Items given the neutral "Not scanned" chip, with or without a cause chip. */
  notScannedChips: number;
  /** Items flagged for warnings only: no chip until this count has been read. */
  warningsOnly: number;
}

const PAGE = 500;

/** Computes every active item's signal. With `apply` false it only counts. */
export async function computeSignals(repo: IndexRepository, now: Date, apply: boolean): Promise<SignalReport> {
  const report: SignalReport = {
    applied: apply,
    items: 0,
    tiers: new Map(),
    chips: 0,
    causes: { critical: 0, blocked: 0, "runs-commands": 0 },
    notScannedChips: 0,
    warningsOnly: 0,
  };
  const count = (kind: ItemKind, badge: string, tier: string) => {
    const key = `${kind} ${badge} ${tier}`;
    report.tiers.set(key, (report.tiers.get(key) ?? 0) + 1);
  };
  let after = "";
  for (;;) {
    const inputs = await repo.signalInputsAfter(after, PAGE);
    if (inputs.length === 0) break;
    const signals = inputs.map((input) => {
      const s = computeSignal(input, now);
      const kind = input.item.kind;
      count(kind, "exposure", s.exposure);
      count(kind, "evidence", s.evidence);
      count(kind, "source", s.source);
      if (s.remote) count(kind, "flag", "remote");
      const causes = [
        // A block hides the scan's own verdict in Evidence, so the cause reads the scan.
        ...(input.scan?.status === "failed" ? (["critical"] as const) : []),
        ...(s.evidence === "blocked" ? (["blocked"] as const) : []),
        ...(s.exposure === "runs-commands" ? (["runs-commands"] as const) : []),
      ];
      for (const cause of causes) report.causes[cause]++;
      if (causes.length) report.chips++;
      else if (s.evidence === "flagged") report.warningsOnly++;
      if (s.evidence === "not-scanned") report.notScannedChips++;
      return s;
    });
    if (apply) await repo.putSignals(signals);
    report.items += signals.length;
    after = inputs[inputs.length - 1]!.item.id;
  }
  return report;
}

export function formatSignalReport(r: SignalReport): string {
  return [
    r.applied ? `stored signals for ${r.items} items` : `dry run: ${r.items} items, nothing stored (--apply stores)`,
    ...[...r.tiers].sort(([a], [b]) => a.localeCompare(b)).map(([key, n]) => `  ${key}: ${n}`),
    `items with a cause chip: ${r.chips} (critical ${r.causes.critical}, blocked ${r.causes.blocked}, runs commands ${r.causes["runs-commands"]})`,
    `items with a "Not scanned" chip: ${r.notScannedChips}`,
    `flagged for warnings only, no chip: ${r.warningsOnly}`,
  ].join("\n");
}
