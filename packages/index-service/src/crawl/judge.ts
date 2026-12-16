// The one-time judgement (IQ-12): every item listed under the old rules is judged by the listing
// bar once. A dry run counts what would be unlisted, by reason and kind, and writes nothing; an
// applied run unlists those items, watches their repos and lets the crawl unlist from then on.
// Nothing is deleted: unlisted items keep their versions, archives and scans.
import type { IndexRepository } from "../repository.js";
import type { Item, ItemKind } from "../types.js";
import { readInstall } from "../install.js";
import { NOT_OFFERED } from "../sources/plugins.js";
import { APP_SKILL, JUDGED_KEY, judgeReason, TEST_FOLDER, type BarReason, type RepoFacts } from "./bar.js";
import { curatedRepo, mcpRule, REPO_GONE } from "./curation.js";
import { clearEtag, delist, releaseCopies } from "./ops.js";
import { writeState } from "./state.js";

const PAGE = 1000;

export interface JudgeReport {
  applied: boolean;
  /** Listed items judged. */
  items: number;
  /** Items that stay listed. */
  kept: number;
  /** Items unlisted (or that would be), by reason, then by kind. */
  unlisted: Record<string, Partial<Record<ItemKind, number>>>;
  /** GitHub repos judged, and those found below the bar. */
  repos: number;
  reposWatched: number;
  /** MCP entries kept unjudged: their repo is a candidate the batched check has not answered for. */
  mcpUnchecked: number;
  /** MCP entries kept unjudged because their repo was never stored as a candidate. */
  mcpNoRecord: number;
}

type Slim = Pick<Item, "id" | "kind" | "name" | "path" | "repo" | "stars" | "firstSeen" | "lastActivity" | "install" | "description">;

const minIso = (a: string | undefined, b: string | undefined): string | undefined => (a === undefined ? b : b === undefined || a <= b ? a : b);
const maxIso = (a: string | undefined, b: string | undefined): string | undefined => (a === undefined ? b : b === undefined || a >= b ? a : b);

/**
 * A collection as far as its listed items show it (decision 9): a plugin at the root or listed by
 * the repo's own marketplace.json, a SKILL.md at the root or under skills/, or a sweep topic. The
 * walk sees the whole tree and decides again on each push.
 */
function looksLikeCollection(items: Slim[], topical: boolean | undefined): boolean {
  if (topical) return true;
  return items.some(
    (i) =>
      (i.kind === "plugin" && (i.path === undefined || i.install !== undefined)) ||
      (i.kind === "skill" && (i.path === undefined || i.path.startsWith("skills/"))),
  );
}

export async function judgeIndex(repo: IndexRepository, now: Date, apply: boolean): Promise<JudgeReport> {
  const at = now.toISOString();
  const report: JudgeReport = { applied: apply, items: 0, kept: 0, unlisted: {}, repos: 0, reposWatched: 0, mcpUnchecked: 0, mcpNoRecord: 0 };
  const byRepo = new Map<string, Slim[]>();
  const mcp: Slim[] = [];
  for (let after = ""; ; ) {
    const page = await repo.activeItemsAfter(after, PAGE);
    if (page.length === 0) break;
    after = page.at(-1)!.id;
    for (const i of page) {
      const slim: Slim = { id: i.id, kind: i.kind, name: i.name, description: i.description, firstSeen: i.firstSeen, ...(i.path !== undefined ? { path: i.path } : {}), ...(i.repo !== undefined ? { repo: i.repo } : {}), ...(i.stars !== undefined ? { stars: i.stars } : {}), ...(i.lastActivity !== undefined ? { lastActivity: i.lastActivity } : {}), ...(i.install !== undefined ? { install: i.install } : {}) };
      report.items++;
      if (i.id.startsWith("gh:") && i.repo !== undefined) {
        const key = i.repo.toLowerCase();
        byRepo.set(key, [...(byRepo.get(key) ?? []), slim]);
      } else mcp.push(slim);
    }
  }

  const verdicts: Array<{ id: string; kind: ItemKind; reason: string }> = [];
  const watch: Array<{ name: string; reason: BarReason }> = [];
  for (const items of byRepo.values()) {
    report.repos++;
    const name = items[0]!.repo!;
    const c = await repo.getCandidate(name);
    // What the check last saw; for a repo it has not seen, what the last walk stored on the items.
    const curated = curatedRepo(name);
    let facts: RepoFacts = { archived: c?.archived === true, firstSeen: c?.firstSeen, ...(curated ? { curated } : {}) };
    for (const i of items) facts = { ...facts, firstSeen: minIso(facts.firstSeen, i.firstSeen) };
    // A check from before migration 018 stored stars but no push time: the items' last push stands in.
    let itemPush: string | undefined;
    for (const i of items) itemPush = maxIso(itemPush, i.lastActivity);
    if (c?.checked) facts = { ...facts, stars: c.stars, pushedAt: c.pushedAt ?? itemPush };
    else facts = { ...facts, stars: Math.max(0, ...items.map((i) => i.stars ?? 0)), pushedAt: itemPush };
    const reason = judgeReason(facts, now);
    if (reason !== null) {
      report.reposWatched++;
      watch.push({ name, reason });
      for (const i of items) verdicts.push({ id: i.id, kind: i.kind, reason });
      continue;
    }
    const collection = looksLikeCollection(items, c?.topical);
    for (const i of items) {
      if (i.kind !== "skill") continue;
      if (NOT_OFFERED.test(i.path ?? "")) verdicts.push({ id: i.id, kind: i.kind, reason: TEST_FOLDER });
      else if (!collection) verdicts.push({ id: i.id, kind: i.kind, reason: APP_SKILL });
    }
  }
  for (const i of mcp) {
    // A person's rule first (src/crawl/curation.ts): a vendor's own server stays, an entry a rule hides goes.
    // The registry name is the id after "mcp:"; the stored name may be clamped.
    // Installable is assumed: a stored row has only what harness-kit can install, and rows stored before
    // install data existed have none, so NO_INSTALL is left to the crawl, which reads the registry entry.
    const install = readInstall(i.install);
    const rule = mcpRule({
      name: i.id.slice("mcp:".length),
      ...(i.repo !== undefined ? { repo: i.repo } : {}),
      installable: true,
      description: i.description,
      ...(install?.kind === "mcp" ? { remotes: install.remotes.map((r) => r.url), packaged: install.packages.length > 0 } : {}),
    });
    if (rule === "show") continue;
    if (rule !== undefined) {
      verdicts.push({ id: i.id, kind: i.kind, reason: rule });
      continue;
    }
    // No repo, nothing to judge it by: it stays listed (IQ-9).
    if (i.repo === undefined) continue;
    const c = await repo.getCandidate(i.repo);
    if (c?.gone) {
      verdicts.push({ id: i.id, kind: i.kind, reason: REPO_GONE });
      continue;
    }
    if (!c?.checked) {
      if (c) report.mcpUnchecked++;
      else report.mcpNoRecord++;
      continue;
    }
    const reason = judgeReason({ stars: c.stars, archived: c.archived, firstSeen: c.firstSeen, ...(c.pushedAt !== undefined ? { pushedAt: c.pushedAt } : {}) }, now);
    if (reason !== null) verdicts.push({ id: i.id, kind: i.kind, reason });
  }

  for (const v of verdicts) {
    const counts = (report.unlisted[v.reason] ??= {});
    counts[v.kind] = (counts[v.kind] ?? 0) + 1;
  }
  report.kept = report.items - verdicts.length;
  if (!apply) return report;

  for (const v of verdicts) if (await delist(repo, v.id, v.reason, at)) await releaseCopies(repo, v.id, at);
  for (const w of watch) {
    if (!(await repo.getCandidate(w.name))) await repo.addCandidates([w.name], "known", at);
    await repo.watchCandidate(w.name, w.reason);
    // Read again in full once it meets the bar, so the walk revives its items.
    await clearEtag(repo, w.name, at);
  }
  // Last, so an interrupted run is simply run again. The next crawl's markCopies shows copies of unlisted items.
  await writeState(repo, JUDGED_KEY, at, { cursor: at });
  return report;
}

/** The report as the admin CLI prints it. */
export function formatJudgeReport(r: JudgeReport): string {
  const lines = [
    r.applied ? "index judged by the listing bar:" : "dry run, nothing changed. The index judged by the listing bar would give:",
    `  listed items judged: ${r.items}`,
    `  stay listed: ${r.kept}`,
    `  ${r.applied ? "unlisted" : "to unlist"}: ${r.items - r.kept}`,
  ];
  for (const [reason, kinds] of Object.entries(r.unlisted).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const total = Object.values(kinds).reduce((n, k) => n + (k ?? 0), 0);
    const parts = Object.entries(kinds).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${k} ${n}`);
    lines.push(`    ${reason}: ${total} (${parts.join(", ")})`);
  }
  lines.push(`  GitHub repos judged: ${r.repos}, below the bar: ${r.reposWatched}`);
  lines.push(`  MCP entries whose repo is not checked yet, kept: ${r.mcpUnchecked}`);
  lines.push(`  MCP entries whose repo has no record, kept: ${r.mcpNoRecord}`);
  if (!r.applied) lines.push("Run with --apply to unlist them. Nothing is deleted.");
  return lines.join("\n");
}
