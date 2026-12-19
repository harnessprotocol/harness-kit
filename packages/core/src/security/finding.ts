import type { SecurityFinding, SecurityFindingCategory, SecurityFindingSeverity } from "@harness-kit/shared";
import { findingId } from "./rules.js";

/** A finding from a static check. `rule` names the check, so it can be measured and gated. */
export function staticFinding(
  rule: string,
  severity: SecurityFindingSeverity,
  category: SecurityFindingCategory,
  message: string,
  filePath: string,
  line?: number,
  snippet?: string,
  recommendation?: string,
): SecurityFinding {
  return {
    id: findingId(),
    rule,
    severity,
    category,
    message,
    file_path: filePath,
    line_number: line,
    code_snippet: snippet === undefined ? undefined : clip(snippet),
    recommendation,
  };
}

export function clip(text: string, max = 200): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}...` : trimmed;
}

/** At most this many findings of one rule per file, so a hostile file cannot flood a report. */
export const MAX_PER_RULE_PER_FILE = 20;

/** 1-based line number of a string index. */
export function lineOf(content: string, index: number): number {
  let line = 1;
  for (let i = content.indexOf("\n"); i !== -1 && i < index; i = content.indexOf("\n", i + 1)) line++;
  return line;
}

const INSTRUCTION = /\.(?:md|mdx|mdc)$/i;
/** Text an agent reads as instructions. */
export function isInstructionPath(path: string): boolean {
  return INSTRUCTION.test(path) || path === ".claude-plugin/plugin.json";
}

const CODE = /\.(?:sh|bash|zsh|fish|js|mjs|cjs|jsx|ts|tsx|py|rb|ps1|bat|cmd)$/i;
/** A file that runs: a script by extension, or anything in a hooks/ or scripts/ folder. */
export function isCodePath(path: string): boolean {
  if (CODE.test(path)) return true;
  const dirs = path.toLowerCase().split("/").slice(0, -1);
  return (dirs.includes("hooks") || dirs.includes("scripts")) && !/\.(?:json|md|mdx|mdc|yaml|yml|txt|csv|tsv)$/i.test(path);
}
