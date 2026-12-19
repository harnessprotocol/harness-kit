// Operator CLI: delist, block, unblock, pause, status, wide-crawl cost and gate, the one-time judgement. Importing this file runs nothing: the
// guard below calls the CLI only when this file is the process's entry script. It runs with an
// operator's DATABASE_URL, not a service account, and works without a crawl. It never signs
// anything: the signer re-signs the blocklist on its next run. Output holds item ids, digests and
// the operator's own reason text, never a connection string or a credential.
import type { Pool } from "pg";
import { delist, releaseCopies } from "../crawl/ops.js";
import { PostgresIndexRepository } from "../postgres.js";
import type { IndexRepository } from "../repository.js";
import type { FlagName } from "../types.js";
import { isValidItemId, MAX_ID_LENGTH } from "../ids.js";
import { createPool, SHORT_STATEMENT_MS } from "../db.js";
import { isEntryScript } from "./util.js";
import { formatJudgeReport, judgeIndex } from "../crawl/judge.js";
import { computeSignals, formatSignalReport } from "../signals.js";
import { MARK_COPIES_KEY, noCoverKey, WIDE_GATE_ITEMS, WIDE_GATE_KEY } from "../crawl/state.js";

const USAGE = `usage:
  admin delist <itemId> --reason <text>
  admin block <itemId> [--digest <digest>] --reason <text>
  admin unblock <itemId> [--digest <digest>] --reason <text>
  admin pause crawl|first-party-only on|off
  admin status
  admin hide-cover <itemId>
  admin recrawl
  admin wide
  admin resume-wide
  admin judge-index [--apply]
  admin signals [--apply]
Item ids: gh:<owner>/<repo>[/<path>] or mcp:<name>. Digests: 64 lowercase hex characters.
Reasons: 1 to 500 characters.`;

const REASON_MAX = 500;
const RESIGN_NOTE = "The signer re-signs the blocklist on its next run.";

class AdminError extends Error {}
class UsageError extends AdminError {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
  }
}

const DIGEST = /^[0-9a-f]{64}$/;

function validId(raw: string | undefined): string {
  if (raw === undefined) throw new UsageError("missing item id");
  if (!isValidItemId(raw)) {
    throw new AdminError(`invalid item id: expected gh:<owner>/<repo>[/<path>] or mcp:<name>, at most ${MAX_ID_LENGTH} characters, no control characters`);
  }
  return raw;
}

function validDigest(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (!DIGEST.test(raw)) throw new AdminError("invalid digest: expected 64 lowercase hex characters");
  return raw;
}

/** Operator text goes into jsonb and an append-only log: no control characters, whitespace collapsed. */
function validReason(raw: string | undefined): string {
  if (raw === undefined) throw new AdminError("--reason is required");
  if (/(?![\t\n\r])\p{Cc}|\p{Cf}/u.test(raw)) {
    throw new AdminError("--reason must not contain control characters");
  }
  const reason = raw.replace(/\s+/g, " ").trim();
  if (reason.length === 0) throw new AdminError("--reason must not be empty");
  if (reason.length > REASON_MAX) throw new AdminError(`--reason must be at most ${REASON_MAX} characters`);
  return reason;
}

interface Parsed {
  positionals: string[];
  flags: Map<string, string>;
}

function parse(args: string[], allowed: readonly string[]): Parsed {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    if (!allowed.includes(arg)) throw new UsageError(`unknown flag: ${arg.slice(0, 40)}`);
    if (flags.has(arg)) throw new UsageError(`${arg} given twice`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new AdminError(`${arg} requires a value`);
    flags.set(arg, value);
    i++;
  }
  return { positionals, flags };
}

function onOff(raw: string | undefined): boolean {
  if (raw === "on") return true;
  if (raw === "off") return false;
  throw new UsageError("expected on or off");
}

const label = (on: boolean): string => (on ? "on" : "off");

async function doDelist(repo: IndexRepository, args: string[], at: string): Promise<string> {
  const { positionals, flags } = parse(args, ["--reason"]);
  if (positionals.length !== 1) throw new UsageError("delist takes one item id");
  const id = validId(positionals[0]);
  const reason = validReason(flags.get("--reason"));
  const item = await repo.getItem(id);
  if (!item) throw new AdminError(`no such item: ${id}`);
  if (item.status === "delisted") return `${id} is already delisted; nothing changed`;
  if (await delist(repo, id, reason, at)) await releaseCopies(repo, id, at);
  // If the delisted item was the listed one of a set of copies, the others show again now.
  await repo.markCopies();
  return `delisted ${id}: ${reason}\nThe item is hidden from search and its versions are kept.`;
}

async function doBlock(repo: IndexRepository, args: string[], at: string): Promise<string> {
  const { positionals, flags } = parse(args, ["--reason", "--digest"]);
  if (positionals.length !== 1) throw new UsageError("block takes one item id");
  const id = validId(positionals[0]);
  const digest = validDigest(flags.get("--digest"));
  const reason = validReason(flags.get("--reason"));
  const known = (await repo.getItem(id)) !== null;
  await repo.block({ itemId: id, ...(digest !== undefined ? { digest } : {}), reason, at });
  // A blocked item keeps no public copy of its picture.
  await hideCover(repo, id, at);
  await repo.appendEvent({ at, type: "blocked", itemId: id, ...(digest !== undefined ? { digest } : {}), reason });
  const lines = [`blocked ${id}${digest ? ` ${digest}` : ""}: ${reason}`];
  if (!known) lines.push(`warning: ${id} is not in the index; the entry applies if it appears`);
  lines.push(RESIGN_NOTE);
  return lines.join("\n");
}

async function doUnblock(repo: IndexRepository, args: string[], at: string): Promise<string> {
  const { positionals, flags } = parse(args, ["--reason", "--digest"]);
  if (positionals.length !== 1) throw new UsageError("unblock takes one item id");
  const id = validId(positionals[0]);
  const digest = validDigest(flags.get("--digest"));
  const reason = validReason(flags.get("--reason"));
  const exists = (await repo.blocklist()).some((b) => b.itemId === id && b.digest === digest);
  if (!exists) return `no matching blocklist entry for ${id}${digest ? ` ${digest}` : ""}; nothing changed`;
  // Event first, then the delete. Events are at-least-once: a crash between the two leaves an
  // extra event, and a re-run still finds the entry and completes the removal.
  await repo.appendEvent({ at, type: "unblocked", itemId: id, ...(digest !== undefined ? { digest } : {}), reason });
  await repo.unblock(id, digest);
  return `unblocked ${id}${digest ? ` ${digest}` : ""}: ${reason}\n${RESIGN_NOTE}`;
}

async function doPause(repo: IndexRepository, args: string[]): Promise<string> {
  const { positionals } = parse(args, []);
  if (positionals.length !== 2) throw new UsageError("pause takes a switch and on or off");
  const names: Record<string, FlagName> = { crawl: "crawlPaused", "first-party-only": "firstPartyOnly" };
  const name = Object.hasOwn(names, positionals[0]!) ? names[positionals[0]!] : undefined;
  if (!name) throw new UsageError(`unknown switch: ${positionals[0]!.slice(0, 40)}`);
  const value = onOff(positionals[1]);
  await repo.setFlag(name, value);
  return `${name}: ${label(value)}`;
}

/** The flag first: a crawl that saves the picture again after this loses it at its next sweep. */
async function hideCover(repo: IndexRepository, id: string, at: string): Promise<void> {
  await repo.putCrawlState({ key: noCoverKey(id), cursor: "1", updatedAt: at });
  await repo.clearCover(id);
}

async function doHideCover(repo: IndexRepository, args: string[], at: string): Promise<string> {
  const id = validId(args[0]);
  if (args.length > 1) throw new UsageError("hide-cover takes one item id");
  const item = await repo.getItem(id);
  if (!item) throw new AdminError("no such item");
  await hideCover(repo, id, at);
  return "picture hidden; the next crawl deletes the copy";
}

async function doRecrawl(repo: IndexRepository, args: string[]): Promise<string> {
  if (args.length > 0) throw new UsageError("recrawl takes no arguments");
  return `repos to be read again: ${await repo.clearRepoEtags()}`;
}

async function wideReport(repo: IndexRepository): Promise<string[]> {
  const [gate, copies, cost] = await Promise.all([repo.getCrawlState(WIDE_GATE_KEY), repo.getCrawlState(MARK_COPIES_KEY), repo.costReport()]);
  const counted = gate?.cursor ?? "0";
  const state = counted === "open" ? "lifted" : Number(counted) >= WIDE_GATE_ITEMS ? `closed at ${counted} items` : `open, ${counted} of ${WIDE_GATE_ITEMS} items`;
  return [
    `wide-crawl gate: ${state}`,
    `database size: ${(cost.databaseBytes / 1024 ** 2).toFixed(1)} MiB`,
    `versions stored: ${cost.versions}`,
    `scans waiting: ${cost.scanQueue}${cost.oldestQueued ? ` (oldest queued ${cost.oldestQueued})` : ""}`,
    `last markCopies: ${copies?.cursor !== undefined ? `${copies.cursor} ms` : "not recorded"}`,
    "archive storage: gcloud storage du -s gs://<archive bucket>",
  ];
}

async function doWide(repo: IndexRepository, args: string[]): Promise<string> {
  if (args.length > 0) throw new UsageError("wide takes no arguments");
  return (await wideReport(repo)).join("\n");
}

/** Lifts the gate for good, after printing what the wide crawl has cost so far. */
async function doResumeWide(repo: IndexRepository, args: string[], at: string): Promise<string> {
  if (args.length > 0) throw new UsageError("resume-wide takes no arguments");
  const report = await wideReport(repo);
  await repo.putCrawlState({ key: WIDE_GATE_KEY, cursor: "open", updatedAt: at });
  return [...report, "wide-crawl gate lifted: the next crawl walks every repo search found"].join("\n");
}

/**
 * The one-time judgement of the index by the listing bar (specs/index-quality IQ-12). A dry run
 * unless --apply is given: it prints what would be unlisted, by reason, and changes nothing.
 */
async function doJudgeIndex(repo: IndexRepository, args: string[], now: Date): Promise<string> {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--apply")) throw new UsageError("judge-index takes only --apply");
  return formatJudgeReport(await judgeIndex(repo, now, args[0] === "--apply"));
}

/** Security badges for every listed item (specs/index-security). A dry run prints the counts and stores nothing. */
async function doSignals(repo: IndexRepository, args: string[], now: Date): Promise<string> {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--apply")) throw new UsageError("signals takes only --apply");
  return formatSignalReport(await computeSignals(repo, now, args[0] === "--apply"));
}

async function doStatus(repo: IndexRepository, args: string[]): Promise<string> {
  if (args.length > 0) throw new UsageError("status takes no arguments");
  const [flags, counts, blocklist] = await Promise.all([repo.getFlags(), repo.countItemsByStatus(), repo.blocklist()]);
  return [
    `crawlPaused: ${label(flags.crawlPaused)}`,
    `firstPartyOnly: ${label(flags.firstPartyOnly)}`,
    "items:",
    `  active: ${counts.active}`,
    `  missing: ${counts.missing}`,
    `  delisted: ${counts.delisted}`,
    `blocklist: ${blocklist.length}`,
  ].join("\n");
}

/** Runs one admin command and returns its output text. Throws AdminError with a one-line message (usage errors add the usage text). */
export async function runAdmin(argv: string[], repo: IndexRepository, now: () => Date = () => new Date()): Promise<string> {
  const [command, ...args] = argv;
  switch (command) {
    case "delist":
      return doDelist(repo, args, now().toISOString());
    case "block":
      return doBlock(repo, args, now().toISOString());
    case "unblock":
      return doUnblock(repo, args, now().toISOString());
    case "pause":
      return doPause(repo, args);
    case "status":
      return doStatus(repo, args);
    case "hide-cover":
      return doHideCover(repo, args, now().toISOString());
    case "recrawl":
      return doRecrawl(repo, args);
    case "wide":
      return doWide(repo, args);
    case "resume-wide":
      return doResumeWide(repo, args, now().toISOString());
    case "judge-index":
      return doJudgeIndex(repo, args, now());
    case "signals":
      return doSignals(repo, args, now());
    default:
      throw new UsageError(command === undefined ? "missing command" : `unknown command: ${command.slice(0, 40)}`);
  }
}

export interface MainOptions {
  /** Test seam: use this repository instead of connecting to DATABASE_URL. */
  repo?: IndexRepository;
}

/** Env: DATABASE_URL (an operator's credentials, not a service account). Prints the output and returns it. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, options: MainOptions = {}): Promise<string> {
  let pool: Pool | undefined;
  let repo = options.repo;
  if (!repo) {
    if (!env.DATABASE_URL) throw new AdminError("DATABASE_URL is required");
    pool = createPool(env.DATABASE_URL, { statementTimeoutMs: SHORT_STATEMENT_MS, max: 1 });
    repo = new PostgresIndexRepository(pool);
  }
  try {
    const out = await runAdmin(argv, repo);
    console.log(out);
    return out;
  } finally {
    await pool?.end();
  }
}

/** One line, with no connection string. Our own errors keep their message; others show class and code only. */
function describeFailure(error: unknown): string {
  if (error instanceof AdminError) return error.message;
  const name = error instanceof Error ? error.constructor.name : "Error";
  const code = (error as { code?: unknown } | null)?.code;
  return `admin failed: ${name}${typeof code === "string" ? ` (${code})` : ""}`;
}

if (isEntryScript(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(describeFailure(error));
    process.exitCode = 1;
  });
}
