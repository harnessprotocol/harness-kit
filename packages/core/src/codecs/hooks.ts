import { parse as parseJsonc, printParseErrorCode } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { parseErrorMessage, redactText } from "../portability/redact.js";
import { digestValue } from "../portability/resource-model.js";
import { sanitizeCommandArgs } from "../portability/secrets.js";
import { isRecord } from "../utils/is-record.js";

/**
 * READ-ONLY codec for the hooks a tool runs on its own events. Two layouts are
 * in use, both under a top-level `hooks` map keyed by event name:
 * - grouped (Claude Code, Codex, Gemini CLI): `[{ matcher, hooks: [handler] }]`;
 * - flat (Cursor, Copilot CLI): `[{ matcher, ...handler }]`.
 * One file may mix them, so the layout is decided per item.
 */
export interface HookStoreValue {
  event: string;
  matcher?: string;
  /** "command" when the file names none. */
  type: string;
  /** What runs: a command line, a URL, `server/tool` or a prompt. Secrets are already hidden. */
  action: string;
}

export interface HooksReadResult {
  entries: Array<{ name: string; value: HookStoreValue }>;
  skipped: Array<{ reason: string }>;
  /** The file holds `disableAllHooks: true`, so its tool runs none of them. */
  off: boolean;
}

const PLACEHOLDER = "<secret>";
/** Shell words, so a quoted value with spaces is hidden whole. */
const WORDS = /(?:"[^"]*"|'[^']*'|\S)+/g;
/** A row name holds the whole action up to this length. */
const MAX_NAME_ACTION = 160;

/**
 * Hide secrets in a command line. Hook names reach the CLI's output and the
 * desktop's stored snapshots, so nothing unredacted leaves this codec.
 */
function hideSecrets(text: string): string {
  const words = sanitizeCommandArgs(text.replace(/\s+/g, " ").match(WORDS) ?? [], PLACEHOLDER);
  return redactText(words.join(" "));
}

/** One line for the row name. A long action keeps its start and a short digest, so two of them stay apart. */
function shortAction(action: string): string {
  if (action.length <= MAX_NAME_ACTION) return action;
  const digest = digestValue(action).slice("sha256:".length, "sha256:".length + 8);
  return `${action.slice(0, MAX_NAME_ACTION)}… (${digest})`;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function actionOf(handler: Record<string, unknown>): string | undefined {
  const command =
    text(handler.command) ?? text(handler.exec) ?? text(handler.bash) ?? text(handler.powershell);
  if (command !== undefined) {
    const args = Array.isArray(handler.args)
      ? handler.args.filter((arg): arg is string => typeof arg === "string")
      : [];
    // Hidden before joining, while each argument is still whole.
    return [command, ...sanitizeCommandArgs(args, PLACEHOLDER)].join(" ");
  }
  const tool = text(handler.tool);
  if (tool !== undefined) return [text(handler.server), tool].filter(Boolean).join("/");
  return text(handler.url) ?? text(handler.prompt);
}

/** An absent, empty or `*` matcher all mean every tool. */
function matcherOf(item: Record<string, unknown>): string | undefined {
  const matcher = text(item.matcher);
  return matcher === undefined || matcher === "*" ? undefined : matcher;
}

/** Read the hooks out of a parsed settings or hooks file. */
function readHooksDocument(doc: unknown): HooksReadResult {
  const result: HooksReadResult = { entries: [], skipped: [], off: false };
  if (!isRecord(doc) || doc.hooks === undefined) return result;
  result.off = doc.disableAllHooks === true;
  if (!isRecord(doc.hooks)) {
    result.skipped.push({ reason: "'hooks' is not a map of events, so its hooks are not listed." });
    return result;
  }

  for (const [event, items] of Object.entries(doc.hooks)) {
    // Codex keeps its own per-hook bookkeeping in `[hooks.state]`.
    if (event === "state" && isRecord(items)) continue;
    if (!Array.isArray(items)) {
      result.skipped.push({ reason: `hooks for '${event}' are not a list, so they are not listed.` });
      continue;
    }
    for (const item of items) {
      const handlers = isRecord(item) && Array.isArray(item.hooks) ? item.hooks : [item];
      const matcher = isRecord(item) ? matcherOf(item) : undefined;
      for (const handler of handlers) {
        const raw = isRecord(handler) ? actionOf(handler) : undefined;
        if (raw === undefined) {
          result.skipped.push({ reason: `a hook for '${event}' has nothing to run, so it is not listed.` });
          continue;
        }
        const action = hideSecrets(raw);
        result.entries.push({
          name: [event, matcher, shortAction(action)].filter(Boolean).join(" · "),
          value: {
            event,
            ...(matcher === undefined ? {} : { matcher }),
            type: text((handler as Record<string, unknown>).type) ?? "command",
            action,
          },
        });
      }
    }
  }
  return result;
}

function invalid(syntax: string, error: string): HooksReadResult {
  return { entries: [], skipped: [{ reason: `hooks not read, invalid ${syntax}: ${error}` }], off: false };
}

export function readJsonHooks(content: string): HooksReadResult {
  // An empty file is a tool's way of holding no settings yet.
  if (content.trim() === "") return readHooksDocument(undefined);
  const errors: ParseError[] = [];
  const doc: unknown = parseJsonc(content, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    return invalid("JSON", `${printParseErrorCode(errors[0]!.error)} at offset ${errors[0]!.offset}`);
  }
  return readHooksDocument(doc);
}

export function readTomlHooks(content: string): HooksReadResult {
  let doc: unknown;
  try {
    doc = parseToml(content);
  } catch (error) {
    return invalid("TOML", parseErrorMessage(error));
  }
  return readHooksDocument(doc);
}
