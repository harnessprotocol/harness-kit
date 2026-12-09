import { parseErrorMessage } from "../portability/redact.js";
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parse as parseJsonc,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";
import type { Node as JsonNode, ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { Document, isMap, isScalar, parseDocument } from "yaml";
import type { Pair } from "yaml";
import { isRecord } from "../utils/is-record.js";
import { tableHeader, tomlKey, tomlString, writeTomlManagedTable } from "./toml-codex.js";

/**
 * Syntax-only codecs for the MCP map inside a config file. Entries are opaque
 * records: field names and dialect rules belong to the callers. Writes touch
 * only the edited entry's bytes (JSON excepted, which has no comments to keep).
 */

export type Syntax = "json" | "jsonc" | "toml" | "yaml";

/** Thrown by `writeMcpEntry` when the file does not parse; the file is never rewritten. */
export class McpFileParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpFileParseError";
  }
}

function errorText(error: unknown): string {
  return parseErrorMessage(error);
}

/** Parse errors for JSON/JSONC (comments and trailing commas allowed in jsonc). */
function parseJsonLike(text: string, syntax: "json" | "jsonc"): { value: unknown; error?: string } {
  const errors: ParseError[] = [];
  const value = parseJsonc(text, errors, {
    allowTrailingComma: syntax === "jsonc",
    disallowComments: syntax === "json",
  });
  if (errors.length > 0) {
    const first = errors[0]!;
    return { value: undefined, error: `${printParseErrorCode(first.error)} at offset ${first.offset}` };
  }
  return { value };
}

function walk(value: unknown, root: string[]): unknown {
  let node = value;
  for (const segment of root) node = isRecord(node) ? node[segment] : undefined;
  return node;
}

function parseAny(text: string, syntax: Syntax): { value: unknown; error?: string } {
  try {
    if (syntax === "toml") return { value: parseToml(text) };
    if (syntax === "yaml") {
      const doc = parseDocument(text);
      if (doc.errors.length > 0) return { value: undefined, error: doc.errors[0]!.message };
      return { value: doc.toJS() };
    }
    return parseJsonLike(text, syntax);
  } catch (error) {
    return { value: undefined, error: errorText(error) };
  }
}

/** Read the entries under `root`. Never throws: a parse failure is `{ entries: {}, error }`. */
export function readMcpMap(
  text: string,
  syntax: Syntax,
  root: string[],
): { entries: Record<string, unknown>; error?: string } {
  if (text.trim() === "") return { entries: {} };
  const parsed = parseAny(text, syntax);
  if (parsed.error !== undefined) return { entries: {}, error: parsed.error };
  const node = walk(parsed.value, root);
  return { entries: isRecord(node) ? { ...node } : {} };
}

function inferIndent(text: string): string {
  const match = /^([ \t]+)\S/m.exec(text);
  if (!match) return "  ";
  const indent = match[1]!;
  return indent.startsWith("\t") ? "\t" : " ".repeat(indent.length);
}

/** Index of the first non-space, non-comment character at or after `from`. */
function skipTrivia(text: string, from: number): number {
  let i = from;
  for (;;) {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
    if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? text.length : close + 2;
    } else {
      return i;
    }
  }
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

function lineEnd(text: string, at: number): number {
  const i = text.indexOf("\n", at);
  return i === -1 ? text.length : i;
}

/**
 * Remove one property by hand. `modify` would also swallow the comment that
 * trails a sibling; this removes only the property's own lines (and the comma
 * the removal orphans), or returns null when the property shares a line with
 * other content.
 */
function removeJsoncProperty(text: string, path: string[]): string | null {
  const tree = parseTree(text, [], { allowTrailingComma: true });
  const value = tree && findNodeAtLocation(tree, path);
  const prop = value?.parent;
  const object = prop?.parent;
  if (!prop || !object || object.type !== "object" || prop.type !== "property") return null;

  const start = lineStart(text, prop.offset);
  if (text.slice(start, prop.offset).trim() !== "") return null;
  let end = prop.offset + prop.length;
  const afterValue = skipTrivia(text, end);
  const hasComma = text[afterValue] === ",";
  if (hasComma && text.slice(end, afterValue).includes("\n")) return null;
  if (hasComma) end = afterValue + 1;
  const rest = text.slice(end, lineEnd(text, end));
  if (rest.trim() !== "" && !rest.trim().startsWith("//")) return null;
  const cutEnd = Math.min(lineEnd(text, end) + 1, text.length);

  let result = text.slice(0, start) + text.slice(cutEnd);
  if (!hasComma) {
    // Last property: the comma after the previous one is now trailing.
    const siblings = object.children ?? [];
    const previous = siblings[siblings.indexOf(prop) - 1];
    if (previous) {
      const comma = skipTrivia(text, previous.offset + previous.length);
      if (text[comma] === ",") result = result.slice(0, comma) + result.slice(comma + 1);
    }
  }
  return result;
}

/** `modify` throws a plain Error when a path segment crosses a non-object; surface it as a parse error. */
function jsoncModify(source: string, path: string[], value: unknown) {
  try {
    return modify(source, path, value, {});
  } catch (error) {
    throw new McpFileParseError(`cannot edit jsonc file: ${errorText(error)}`);
  }
}

function writeJsonc(
  text: string,
  root: string[],
  name: string,
  entry: Record<string, unknown> | null,
): string {
  const source = text.trim() === "" ? "{}" : text;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const path = [...root, name];
  const original = parseTree(source, [], { allowTrailingComma: true });
  const exists = original !== undefined && findNodeAtLocation(original, path) !== undefined;

  if (entry === null) {
    if (!exists) return text;
    const removed = removeJsoncProperty(source, path);
    return removed ?? applyEdits(source, jsoncModify(source, path, undefined));
  }

  // Let `modify` place the value (compact), then re-print only the new or
  // replaced property in the file's own indentation.
  let existing = 0;
  if (original) {
    while (existing < path.length && findNodeAtLocation(original, path.slice(0, existing + 1))) {
      existing += 1;
    }
  }
  const depth = Math.min(existing, path.length - 1); // index of the first new/replaced segment
  const edited = applyEdits(source, jsoncModify(source, path, entry));
  const tree = parseTree(edited, [], { allowTrailingComma: true });
  const valueNode: JsonNode | undefined = tree && findNodeAtLocation(tree, path.slice(0, depth + 1));
  const propNode = valueNode?.parent;
  if (!valueNode || !propNode || propNode.type !== "property") return edited;

  const unit = inferIndent(source);
  const baseIndent = unit.repeat(depth + 1);
  const printed = JSON.stringify(parseJsonc(edited.slice(valueNode.offset, valueNode.offset + valueNode.length)), null, unit)
    .replace(/\n/g, `${eol}${baseIndent}`);
  let replaced = edited.slice(0, valueNode.offset) + printed + edited.slice(valueNode.offset + valueNode.length);
  if (exists) return replaced;

  // `modify` inserts the comma right after the previous property's value, so a
  // same-line comment that followed it now trails the new property. Move it back.
  let shift = 0;
  const siblings = propNode.parent?.children ?? [];
  const previous = siblings[siblings.indexOf(propNode) - 1];
  if (previous) {
    const commaAt = previous.offset + previous.length;
    const tailAt = valueNode.offset + printed.length;
    const comment = /^[ \t]*(\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/)/.exec(replaced.slice(tailAt));
    if (replaced[commaAt] === "," && comment) {
      const moved = ` ${comment[1]!.trimEnd()}`;
      replaced =
        replaced.slice(0, commaAt + 1) +
        moved +
        replaced.slice(commaAt + 1, tailAt) +
        replaced.slice(tailAt + comment[0].length);
      shift = moved.length;
    }
  }

  // A new property goes on its own line, with the parent's closing brace on its own line.
  // Fix the tail first so the offsets before it stay valid.
  const afterProp = valueNode.offset + shift + printed.length;
  const closing = /^\s*/.exec(replaced.slice(afterProp))![0];
  let out = replaced;
  if (!closing.includes("\n") && out[afterProp + closing.length] === "}") {
    out = `${out.slice(0, afterProp)}${eol}${unit.repeat(depth)}${out.slice(afterProp + closing.length)}`;
  }
  const keyStart = propNode.offset + shift;
  const gap = /\s*$/.exec(out.slice(0, keyStart))![0];
  if (gap.includes("\n")) return out;
  return `${out.slice(0, keyStart - gap.length)}${eol}${baseIndent}${out.slice(keyStart)}`;
}

function writeJson(
  text: string,
  root: string[],
  name: string,
  entry: Record<string, unknown> | null,
): string {
  const parsed = text.trim() === "" ? { value: {} } : parseJsonLike(text, "json");
  const doc: Record<string, unknown> = isRecord(parsed.value) ? parsed.value : {};
  let node = doc;
  for (const segment of root) {
    const next = node[segment];
    if (!isRecord(next)) {
      if (entry === null) return text;
      node[segment] = {};
    }
    node = node[segment] as Record<string, unknown>;
  }
  if (entry === null) delete node[name];
  else node[name] = entry;
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** End of a YAML pair's own lines, as the offset just past its last line break. */
function yamlPairEnd(text: string, pair: Pair): number {
  const key = pair.key as { range?: [number, number, number] };
  const value = pair.value as { range?: [number, number, number] } | null;
  let end = Math.max(value?.range?.[1] ?? 0, key.range?.[1] ?? 0);
  while (end > 0 && /\s/.test(text[end - 1]!)) end -= 1;
  return Math.min(lineEnd(text, end) + 1, text.length);
}

function indentBlock(block: string, column: number): string {
  const pad = " ".repeat(column);
  return block
    .split("\n")
    .map((line) => (line === "" ? line : pad + line))
    .join("\n");
}

function renderYamlPair(name: string, entry: Record<string, unknown>, unit: number, column: number): string {
  return indentBlock(new Document({ [name]: entry }).toString({ indent: unit }), column);
}

/**
 * Splice the one entry in place by source range, so comments and spacing
 * elsewhere survive byte-for-byte. Flow-style or missing parents fall back to
 * re-serialising the document (comments kept, spacing normalised).
 */
function writeYaml(
  text: string,
  root: string[],
  name: string,
  entry: Record<string, unknown> | null,
): string {
  const doc = parseDocument(text);
  const path = [...root, name];
  const inferred = inferIndent(text);
  const unit = inferred.startsWith("\t") ? 2 : inferred.length;
  const parent = root.length === 0 ? doc.contents : doc.getIn(root, true);
  const pair =
    isMap(parent) && !parent.flow
      ? (parent.items.find((item) => isScalar(item.key) && item.key.value === name) as Pair | undefined)
      : undefined;

  if (entry !== null && root.length > 0 && doc.hasIn(root) && doc.getIn(root) == null) {
    // `extensions:` with nothing under it: treat the null value as an empty map.
    doc.setIn(root, doc.createNode({ [name]: entry }));
    return doc.toString();
  }

  if (entry === null) {
    if (!doc.hasIn(path)) return text;
    if (pair && isScalar(pair.key) && pair.key.range) {
      const start = lineStart(text, pair.key.range[0]);
      return text.slice(0, start) + text.slice(yamlPairEnd(text, pair));
    }
    doc.deleteIn(path);
    return doc.toString();
  }

  if (pair && isScalar(pair.key) && pair.key.range && isMap(parent)) {
    const start = lineStart(text, pair.key.range[0]);
    const column = pair.key.range[0] - start;
    return text.slice(0, start) + renderYamlPair(name, entry, unit, column) + text.slice(yamlPairEnd(text, pair));
  }

  if (isMap(parent) && !parent.flow && parent.items.length > 0) {
    const last = parent.items.at(-1) as Pair;
    if (isScalar(last.key) && last.key.range) {
      const column = last.key.range[0] - lineStart(text, last.key.range[0]);
      const at = yamlPairEnd(text, last);
      const lead = at > 0 && text[at - 1] !== "\n" ? "\n" : "";
      return text.slice(0, at) + lead + renderYamlPair(name, entry, unit, column) + text.slice(at);
    }
  }

  const blank = doc.contents === null || doc.contents === undefined;
  const topLevelBlock = isMap(doc.contents) && !doc.contents.flow;
  if ((blank || topLevelBlock) && !doc.hasIn(root.length === 0 ? [name] : root)) {
    // The root chain is absent: append it whole.
    let nested: Record<string, unknown> = { [name]: entry };
    for (const segment of [...root].reverse()) nested = { [segment]: nested };
    const rendered = new Document(nested).toString({ indent: unit });
    const lead = text === "" || text.endsWith("\n") ? "" : "\n";
    return text + lead + rendered;
  }

  doc.setIn(path, doc.createNode(entry));
  return doc.toString();
}

function tomlValue(value: unknown): string {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  if (isRecord(value)) {
    const pairs = Object.entries(value).map(([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`);
    return pairs.length === 0 ? "{}" : `{ ${pairs.join(", ")} }`;
  }
  throw new McpFileParseError(`cannot represent ${value === null ? "null" : typeof value} in TOML`);
}

function renderTomlEntry(root: string[], name: string, entry: Record<string, unknown>): string[] {
  return [
    tableHeader(root, name),
    ...Object.entries(entry)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}`),
  ];
}

/**
 * Set (`entry`) or remove (`null`) one entry under `root`. Throws
 * `McpFileParseError` and leaves the file alone when it does not parse.
 */
export function writeMcpEntry(
  text: string,
  syntax: Syntax,
  root: string[],
  name: string,
  entry: Record<string, unknown> | null,
): string {
  if (text.trim() !== "") {
    const parsed = parseAny(text, syntax);
    if (parsed.error !== undefined) {
      throw new McpFileParseError(`refusing to edit unparseable ${syntax} file: ${parsed.error}`);
    }
  }
  switch (syntax) {
    case "json":
      return writeJson(text, root, name, entry);
    case "jsonc":
      return writeJsonc(text, root, name, entry);
    case "yaml":
      return writeYaml(text, root, name, entry);
    case "toml":
      return writeTomlManagedTable(
        text,
        root,
        name,
        entry === null ? null : renderTomlEntry(root, name, entry),
        { dropSeparatorAtEof: true },
      );
  }
}
