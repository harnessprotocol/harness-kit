import { resolveRenamedSurfaceId } from "@harness-kit/core";
import type { AdapterId, SurfaceId } from "@harness-kit/core";

/**
 * Display metadata for each core AdapterId: its name and a short mono monogram
 * for the tile beside it.
 */
export interface AdapterMeta {
  name: string;
  monogram: string;
}

export const ADAPTER_META: Record<AdapterId, AdapterMeta> & Partial<Record<SurfaceId, AdapterMeta>> = {
  "claude-code": { name: "Claude Code", monogram: "CC" },
  // The desktop app. Its CLI is the separate `grok-cli` row below.
  "grok-build": { name: "Grok Build", monogram: "GB" },
  copilot: { name: "GitHub Copilot", monogram: "GH" },
  opencode: { name: "OpenCode", monogram: "OC" },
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

/**
 * The `harness=` URL param as an adapter id. A link or restored location that
 * still says `cursor` means the renamed `grok-build` adapter.
 */
export function harnessParam(searchParams: URLSearchParams): string | null {
  const raw = searchParams.get("harness");
  return raw ? resolveRenamedSurfaceId(raw) : null;
}
