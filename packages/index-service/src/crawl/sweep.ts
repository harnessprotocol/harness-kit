// The sweep: each search query split into ranges narrow enough that GitHub returns every
// result, read a page at a time with the position kept in `sweep_slices`.
import { SEARCH_RESULT_CAP, type SearchKind } from "../github.js";
import type { SweepSlice } from "../types.js";

export interface SweepQuery {
  kind: SearchKind;
  q: string;
}

/**
 * In the order a run reads them: plugin manifests, marketplaces, mod hooks and their topics
 * first, skills after. SKILL.md holds millions of files and gets whatever time is left.
 */
export const SWEEP_QUERIES: readonly SweepQuery[] = [
  // Mods: few enough to finish quickly, and nothing else finds them.
  { kind: "code", q: '"modules" filename:hooks.json' },
  { kind: "code", q: "filename:marketplace.json path:.claude-plugin" },
  { kind: "code", q: "filename:plugin.json path:.claude-plugin" },
  { kind: "repo", q: "topic:claude-code-plugin" },
  { kind: "repo", q: "topic:claude-code-plugins" },
  { kind: "repo", q: "topic:claude-plugin" },
  { kind: "repo", q: "topic:claude-code-marketplace" },
  { kind: "repo", q: "topic:claude-code-hooks" },
  { kind: "repo", q: "topic:claude-code-skills" },
  { kind: "repo", q: "topic:claude-skills" },
  { kind: "repo", q: "topic:agent-skills" },
  { kind: "code", q: "filename:SKILL.md" },
];

/** The topics the sweep searches: a repo carrying one is a collection (specs/index-quality). */
export const SWEEP_TOPICS: readonly string[] = SWEEP_QUERIES.filter((q) => q.kind === "repo" && q.q.startsWith("topic:")).map((q) => q.q.slice(6));

/** A query starts again this long after its last range is read. */
export const SWEEP_CYCLE_MS = 7 * 24 * 3600_000;
/** Code search indexes files up to 384 KiB. */
export const MAX_CODE_SIZE = 384 * 1024;
/** Repo search ranges start at GitHub's launch year. */
const FIRST_DAY = Date.UTC(2008, 0, 1) / 86_400_000;
/** Results a split aims for in each part: under the cap, so most parts need no second split. */
const SPLIT_TARGET = 800;
const MAX_PARTS = 16;

/** The key a query's slices are stored under. */
export function sweepKey(q: SweepQuery): string {
  return `${q.kind}:${q.q}`;
}

/** The whole range a new cycle starts from: all indexed file sizes, or every day up to today. */
export function rootRange(q: SweepQuery, now: Date): [number, number] {
  return q.kind === "code" ? [0, MAX_CODE_SIZE] : [FIRST_DAY, Math.floor(now.getTime() / 86_400_000)];
}

function day(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10);
}

/** The search text for one range. */
export function sliceQuery(q: SweepQuery, s: Pick<SweepSlice, "lo" | "hi">): string {
  return q.kind === "code" ? `${q.q} size:${s.lo}..${s.hi}` : `${q.q} created:${day(s.lo)}..${day(s.hi)}`;
}

/**
 * Splits a range that holds `total` results into equal parts, each aiming below the cap.
 * The first part keeps the range's lo, so storing it replaces the range.
 */
export function splitSlice(s: SweepSlice, total: number, at: string): SweepSlice[] {
  const width = s.hi - s.lo + 1;
  const k = Math.min(MAX_PARTS, width, Math.max(2, Math.ceil(total / SPLIT_TARGET)));
  const parts: SweepSlice[] = [];
  for (let i = 0; i < k; i++) {
    const lo = s.lo + Math.floor((i * width) / k);
    const hi = s.lo + Math.floor(((i + 1) * width) / k) - 1;
    parts.push({ query: s.query, lo, hi, page: 1, state: "pending", updatedAt: at });
  }
  return parts;
}

/** Whether a range holds more than one search can return. */
export function overCap(total: number): boolean {
  return total > SEARCH_RESULT_CAP;
}
