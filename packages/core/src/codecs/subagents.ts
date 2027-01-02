import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { parseErrorMessage } from "../portability/redact.js";
import { isRecord } from "../utils/is-record.js";

/** READ-ONLY codecs for subagents: one file each, Markdown with frontmatter or Codex's TOML. */
export interface SubagentStoreValue {
  name: string;
  description?: string;
  /** What the subagent is told. Its model and tools are left out: every tool names those its own way. */
  instructions: string;
}

/**
 * Where a Markdown subagent's name comes from:
 * - `frontmatter`: the `name` field, which the tool requires;
 * - `frontmatter-or-file`: the `name` field, else the file name;
 * - `path`, `path-dashes`: the path inside the folder, joined with `/` or `--`.
 *   A `name` field there is only a display name.
 */
export type SubagentNaming = "frontmatter" | "frontmatter-or-file" | "path" | "path-dashes";

export type SubagentReadResult =
  | { status: "ok"; value: SubagentStoreValue }
  /** Not a subagent, such as a README beside them. */
  | { status: "other" }
  | { status: "invalid"; reason: string };

const FENCE = /^---[ \t]*$/;

/** Frontmatter and body, or null without a closed frontmatter block. */
function splitFrontmatter(content: string): { head: string; body: string } | null {
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (!FENCE.test(lines[0] ?? "")) return null;
  const end = lines.findIndex((line, index) => index > 0 && FENCE.test(line));
  if (end === -1) return null;
  return { head: lines.slice(1, end).join("\n"), body: lines.slice(end + 1).join("\n") };
}

/**
 * The frontmatter's `name` and `description`. Descriptions often hold an
 * unquoted `: `, which the tools accept and YAML does not, so a parse failure
 * falls back to reading the two lines as text.
 */
function readFields(head: string): { name?: string; description?: string } {
  let fields: unknown;
  try {
    fields = parseYaml(head, { logLevel: "error" });
  } catch {
    fields = Object.fromEntries(
      head.split("\n").flatMap((line) => {
        const colon = line.indexOf(":");
        const key = line.slice(0, Math.max(0, colon));
        return key === "name" || key === "description" ? [[key, line.slice(colon + 1)]] : [];
      }),
    );
  }
  if (!isRecord(fields)) return {};
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  return { name: text(fields.name), description: text(fields.description) };
}

/** `segments` is the file's path inside the subagents folder. */
export function readMarkdownSubagent(
  content: string,
  segments: readonly string[],
  naming: SubagentNaming,
): SubagentReadResult {
  const parts = splitFrontmatter(content);
  if (parts === null) return { status: "other" };
  const fields = readFields(parts.head);
  const path = [...segments.slice(0, -1), segments[segments.length - 1]!.replace(/(?:\.agent)?\.md$/i, "")];

  let name: string | undefined;
  if (naming === "path") name = path.join("/");
  else if (naming === "path-dashes") name = path.join("--");
  else name = fields.name ?? (naming === "frontmatter-or-file" ? path[path.length - 1] : undefined);
  if (name === undefined) return { status: "invalid", reason: "has no name in its frontmatter" };

  return {
    status: "ok",
    value: {
      name,
      ...(fields.description === undefined ? {} : { description: fields.description }),
      instructions: parts.body,
    },
  };
}

export function readCodexSubagent(content: string): SubagentReadResult {
  let doc: unknown;
  try {
    doc = parseToml(content);
  } catch (error) {
    return { status: "invalid", reason: `invalid TOML: ${parseErrorMessage(error)}` };
  }
  if (!isRecord(doc) || typeof doc.name !== "string" || doc.name.trim() === "") {
    return { status: "invalid", reason: "has no name" };
  }
  return {
    status: "ok",
    value: {
      name: doc.name.trim(),
      ...(typeof doc.description === "string" ? { description: doc.description.trim() } : {}),
      instructions: typeof doc.developer_instructions === "string" ? doc.developer_instructions : "",
    },
  };
}
