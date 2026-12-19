// What a version holds, and what it adds over the version scanned before it (SC-16 to SC-18).
// Reads the bytes and the report only; nothing runs.
import type { SecurityReport } from "@harness-kit/shared";
import type { ItemFacts } from "./facts.js";

export interface Inventory {
  categories: string[];
  hosts: string[];
  emails: string[];
  installScripts: string[];
  hooks: string[];
  binaries: string[];
  largeFiles: string[];
  commandExec: boolean;
  network: boolean;
}

export interface Drift {
  previousDigest: string;
  added: Partial<Record<"categories" | "hosts" | "emails" | "installScripts" | "hooks" | "binaries" | "largeFiles", string[]>>;
  /** Ways the new version reaches further. Any entry is a reason to review it. */
  gainsReach: string[];
}

// The archive reader refuses files over 1 MiB, so this has to sit well below it.
export const LARGE_FILE_BYTES = 256 * 1024;
const MAX_ENTRIES = 200;
const MAX_TEXT_BYTES = 512 * 1024;
const CODE = /\.(?:sh|bash|zsh|js|mjs|cjs|jsx|ts|tsx|py|rb|ps1|json|toml|ya?ml)$/i;
const HOST = /\bhttps?:\/\/([A-Za-z0-9.-]{1,253})/g;
const EMAIL = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,4}\.[A-Za-z]{2,24}\b/g;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock)$/;

const unique = (values: string[]): string[] => [...new Set(values)].sort().slice(0, MAX_ENTRIES);

export function inventory(files: Array<{ path: string; bytes: Uint8Array }>, report: SecurityReport & { facts?: ItemFacts }): Inventory {
  const hosts: string[] = [];
  const emails: string[] = [];
  const decoder = new TextDecoder("utf-8");
  for (const file of files) {
    // Lockfiles and vendored code name registries and authors, not what this item contacts.
    if (!CODE.test(file.path) || LOCKFILE.test(file.path) || file.path.includes("node_modules/")) continue;
    const text = decoder.decode(file.bytes.subarray(0, MAX_TEXT_BYTES));
    for (const m of text.matchAll(HOST)) hosts.push(m[1].toLowerCase());
    for (const m of text.matchAll(EMAIL)) emails.push(m[0].toLowerCase());
  }
  const byRule = (rule: string) => report.findings.filter((f) => f.rule === rule);
  return {
    categories: unique(report.findings.map((f) => f.category)),
    hosts: unique(hosts),
    emails: unique(emails),
    installScripts: unique(byRule("install-script").map((f) => f.message)),
    hooks: unique(byRule("config-autorun").map((f) => f.message)),
    binaries: unique(byRule("binary-file").map((f) => f.file_path ?? "")),
    largeFiles: unique(files.filter((f) => f.bytes.length > LARGE_FILE_BYTES).map((f) => f.path)),
    commandExec: report.facts?.access.shell === "found",
    network: report.facts?.access.network === "found",
  };
}

const LISTS = ["categories", "hosts", "emails", "installScripts", "hooks", "binaries", "largeFiles"] as const;

export function drift(previousDigest: string, before: Inventory, after: Inventory): Drift {
  const added: Drift["added"] = {};
  for (const key of LISTS) {
    const old = new Set(before[key]);
    const fresh = after[key].filter((v) => !old.has(v));
    if (fresh.length > 0) added[key] = fresh;
  }
  const gainsReach: string[] = [];
  if (after.commandExec && !before.commandExec) gainsReach.push("command execution");
  if (after.network && !before.network) gainsReach.push("network access");
  if (added.installScripts) gainsReach.push("install script");
  if (added.hooks) gainsReach.push("hook");
  if (added.binaries) gainsReach.push("binary");
  return { previousDigest, added, gainsReach };
}
