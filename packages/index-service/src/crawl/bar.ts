import type { BarReasonName } from "../types.js";
import { MCP_REASONS } from "./curation.js";

// The listing bar (specs/index-quality): which repos the crawl walks and lists, and which it only
// watches. Every number of the bar lives here (IQ-14); the Postgres judge takes them as parameters.

const DAY_MS = 86_400_000;

export const BAR = {
  /** A repo with this many stars is listed (IQ-1). */
  stars: 3,
  /** A repo first seen and pushed within this many days is listed below the star count (IQ-2). */
  youngDays: 60,
  /** A listed repo below the bar with no push for this many days is unlisted as quiet (IQ-10). */
  quietDays: 180,
} as const;

/**
 * Why a repo's items are not listed. The bar's own reasons revive when the repo meets the bar
 * again (IQ-11); app-skill and test-folder when the walk finds the item listable again. no-repo is
 * no longer given; it stays in QUALITY_REASONS so entries stored with it are listed again. Opt-out
 * and operator reasons are not here.
 */
export type BarReason = BarReasonName;
export const BAR_REASONS: readonly BarReason[] = ["below-bar", "quiet", "archived", "curated"];
export const APP_SKILL = "app-skill";
export const TEST_FOLDER = "test-folder";
export const NO_REPO = "no-repo";
export const QUALITY_REASONS: readonly string[] = [...BAR_REASONS, APP_SKILL, TEST_FOLDER, NO_REPO, ...MCP_REASONS];

/**
 * Set by `admin judge-index --apply` once every existing item has been judged (IQ-12). Until then
 * the crawl unlists nothing already listed: it only keeps new repos and items below the bar out.
 */
export const JUDGED_KEY = "quality:judged";

/** What is known of a repo for the bar. Unknown fields count against it, except stars. */
export interface RepoFacts {
  stars?: number;
  pushedAt?: string;
  archived?: boolean;
  /** When the index first saw the repo. */
  firstSeen?: string;
  /** A person's decision (src/crawl/curation.ts): "show" lists it unless archived, "hide" never. */
  curated?: "show" | "hide";
}

const within = (iso: string | undefined, days: number, now: Date): boolean =>
  iso !== undefined && Date.parse(iso) >= now.getTime() - days * DAY_MS;

/** IQ-1 and IQ-2. An archived repo never meets it. */
export function meetsBar(f: RepoFacts, now: Date): boolean {
  if (f.archived) return false;
  if ((f.stars ?? 0) >= BAR.stars) return true;
  return within(f.firstSeen, BAR.youngDays, now) && within(f.pushedAt, BAR.youngDays, now);
}

/** No push for BAR.quietDays. An unknown push time is not quiet. */
export function isQuiet(f: RepoFacts, now: Date): boolean {
  return f.pushedAt !== undefined && !within(f.pushedAt, BAR.quietDays, now);
}

/**
 * Whether a repo is walked and listed (null) or watched, and why. A repo already listed stays
 * listed below the bar until it goes quiet (IQ-10); before the one-time judgement (`judged`
 * false) nothing listed is unlisted at all. `previous` is the reason it is watched for now.
 */
export function verdict(f: RepoFacts, listed: boolean, judged: boolean, now: Date, previous?: BarReason): BarReason | null {
  // A person's decision holds before the one-time judgement too.
  if (f.curated === "hide") return "curated";
  if (f.curated === "show") return f.archived ? "archived" : null;
  if (listed && !judged) return null;
  if (f.archived) return "archived";
  if (meetsBar(f, now)) return null;
  if (listed) return isQuiet(f, now) ? "quiet" : null;
  return previous === undefined || previous === "archived" || previous === "curated" ? "below-bar" : previous;
}

/** The one-time judgement (IQ-12) applies the listing bar itself: why an item listed under the old rules goes. */
export function judgeReason(f: RepoFacts, now: Date): BarReason | null {
  if (f.curated === "hide") return "curated";
  if (f.archived) return "archived";
  if (f.curated === "show") return null;
  if (meetsBar(f, now)) return null;
  return isQuiet(f, now) ? "quiet" : "below-bar";
}
