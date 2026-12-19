// Text a person reading the file does not see. Runs on the content as read, before
// anything strips invisible characters for storage.
import type { SecurityFinding } from "@harness-kit/shared";
import { clip, isInstructionPath, lineOf, staticFinding } from "./finding.js";
import { detectAgentInstructions } from "./rules.js";

// An emoji flag spells its region in tag characters; that is not hidden text.
const FLAG = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,7}\u{E007F}/gu;
const TAG = /[\u{E0000}-\u{E007F}]/gu;
// Not U+200C or U+200D: scripts and emoji sequences need them.
const ZERO_WIDTH = /[\u200B\u2060-\u2064\u180E\uFEFF]/g;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/g;
// Ordinary in right-to-left text, so information only.
const MARKS = /[\u061C\u200E\u200F]/g;

const codePoint = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
const escaped = (text: string) => text.replace(/[^\x20-\x7E]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`);

function lineAround(content: string, index: number): string {
  const start = content.lastIndexOf("\n", index) + 1;
  const end = content.indexOf("\n", index);
  return content.slice(Math.max(start, index - 60), Math.min(end === -1 ? content.length : end, index + 100));
}

export function detectHiddenText(filePath: string, content: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const instruction = isInstructionPath(filePath);
  // A byte order mark at the very start is ordinary.
  const text = content.replace(/^\uFEFF/, "").replace(FLAG, "");

  const report = (pattern: RegExp, severity: SecurityFinding["severity"], what: string, extra?: (matches: RegExpMatchArray[]) => string) => {
    const matches = [...text.matchAll(pattern)];
    if (matches.length === 0) return;
    const index = matches[0].index ?? 0;
    const points = [...new Set(matches.map((m) => codePoint(m[0])))].slice(0, 6).join(", ");
    findings.push(
      staticFinding(
        "hidden-unicode",
        severity,
        "hidden_text",
        `${what}: ${matches.length} character${matches.length === 1 ? "" : "s"} (${points})${extra ? extra(matches) : ""}`,
        filePath,
        lineOf(text, index),
        escaped(lineAround(text, index)),
        "Text you cannot see can still be read by an agent.",
      ),
    );
  };

  report(TAG, "critical", "Invisible tag characters", (matches) => {
    const spelled = matches
      .map((m) => m[0].codePointAt(0)! - 0xe0000)
      .filter((c) => c >= 0x20 && c < 0x7f)
      .map((c) => String.fromCharCode(c))
      .join("");
    return spelled ? `, spelling "${clip(spelled, 160)}"` : "";
  });
  report(ZERO_WIDTH, instruction ? "warning" : "info", "Zero-width characters");
  report(BIDI, "warning", "Text direction controls that can reorder what you read");
  report(MARKS, "info", "Text direction marks");

  if (instruction) {
    const escape = text.indexOf("\u001B");
    if (escape !== -1) {
      findings.push(staticFinding("terminal-escape", "warning", "hidden_text", "Terminal escape codes in an instruction file", filePath, lineOf(text, escape), escaped(lineAround(text, escape))));
    }
    // Found by index, not by a bounded pattern: a long comment is still a comment.
    let hidden = 0;
    for (let open = content.indexOf("<!--"); open !== -1 && hidden < 20; ) {
      const close = content.indexOf("-->", open + 4);
      if (close === -1) break;
      const comment = content.slice(open + 4, close);
      for (const f of detectAgentInstructions({ pluginName: "", filePath: "comment.md", content: comment }).findings) {
        if (f.severity === "info") continue;
        hidden++;
        findings.push(staticFinding("hidden-comment", f.severity, "hidden_text", `Hidden in an HTML comment: ${f.message}`, filePath, lineOf(content, open), comment.trim()));
      }
      open = content.indexOf("<!--", close + 3);
    }
  }
  return findings;
}
