import { resolveRenamedSurfaceId } from "@harness-kit/core";
import type { AdapterId, SurfaceId } from "@harness-kit/core";
import type { HarnessInfo } from "@harness-kit/shared";

/**
 * Display metadata for each core AdapterId — name + a short mono monogram
 * (a mono monogram tile, the name, and a mono version).
 *
 * `harnessInfoId` cross-references the Rust `detect_harnesses()` probe (a
 * different, coarser id scheme) so we can show a CLI version string sourced
 * from that existing probe rather than re-probing in core (core's report
 * never populates FleetCell.version — see packages/core/src/fleet/report.ts).
 * Adapters with no corresponding detectHarnesses() entry (agents-md, pi) show
 * no version — that's honest, not a bug.
 */
export interface AdapterMeta {
  name: string;
  monogram: string;
  harnessInfoId?: string;
}

export const ADAPTER_META: Record<AdapterId, AdapterMeta> & Partial<Record<SurfaceId, AdapterMeta>> = {
  "claude-code": { name: "Claude Code", monogram: "CC", harnessInfoId: "claude" },
  "grok-build": { name: "Grok Build", monogram: "GB", harnessInfoId: "grok-build" },
  copilot: { name: "GitHub Copilot", monogram: "GH", harnessInfoId: "copilot" },
  opencode: { name: "OpenCode", monogram: "OC", harnessInfoId: "opencode" },
  pi: { name: "Pi", monogram: "PI" },
  "agents-md": { name: "AGENTS.md tools", monogram: "AM" },
  "grok-cli": { name: "Grok Build CLI", monogram: "GC" },
  antigravity: { name: "Antigravity", monogram: "AG" },
  zed: { name: "Zed", monogram: "ZD" },
  cline: { name: "Cline", monogram: "CL" },
  goose: { name: "Goose", monogram: "GS" },
  kilo: { name: "Kilo Code", monogram: "KC" },
  kiro: { name: "Kiro", monogram: "KR" },
  qwen: { name: "Qwen Code", monogram: "QW" },
  amp: { name: "Amp", monogram: "AP" },
};

/** Look up a version string for `adapterId` from the detectHarnesses() result set. */
export function versionForAdapter(adapterId: AdapterId, harnesses: HarnessInfo[]): string | undefined {
  const meta = ADAPTER_META[adapterId];
  if (!meta.harnessInfoId) return undefined;
  return harnesses.find((h) => h.id === meta.harnessInfoId)?.version;
}

/**
 * The `harness=` URL param as an adapter id. A link or restored location that
 * still says `cursor` means the renamed `grok-build` adapter.
 */
export function harnessParam(searchParams: URLSearchParams): string | null {
  const raw = searchParams.get("harness");
  return raw ? resolveRenamedSurfaceId(raw) : null;
}
