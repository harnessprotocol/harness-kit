import type { SecurityFinding, SecurityFindingCategory } from "@harness-kit/shared";

/**
 * Short names for findings, for places with no room for the full message (a
 * grid cell, a list heading). A name says what was found, never a verdict.
 */
const BY_RULE: Record<string, string> = {
  "config-autorun": "Runs commands by itself",
  "config-server-start": "Hostile start command",
  "config-env-redirect": "Redirects traffic",
  "config-permissions-off": "Turns off permission checks",
  "config-unreadable": "Unreadable config",
  "install-script": "Runs on install",
  "install-token": "Uses a registry token",
  "hidden-unicode": "Hidden text",
  "hidden-comment": "Hidden instructions",
  "terminal-escape": "Terminal escape codes",
  "agent-cli-bypass": "Skips agent permissions",
  "credential-store": "Touches saved logins",
  "split-exfil": "Reads logins and uses the network",
  persistence: "Adds itself to startup",
  "binary-file": "Unreadable program or archive",
  "locked-archive": "Password-protected archive",
  "partial-scan": "Not fully scanned",
};

const BY_CATEGORY: Partial<Record<SecurityFindingCategory, string>> = {
  external_url: "External URL",
  env_var_exfiltration: "Handles secrets",
  filesystem_access: "Broad file access",
  suspicious_script: "Suspicious script",
  permission_request: "Wide permissions",
  network_access: "Network access",
  agent_instruction: "Risky agent instruction",
  binary_content: "File not scanned",
};

export function findingName(finding: Pick<SecurityFinding, "rule" | "category" | "severity">): string {
  // Every local server has this finding as information; only a hostile command raises it.
  if (finding.rule === "config-server-start" && finding.severity === "info") return "Starts a local server";
  const byRule = finding.rule !== undefined && Object.hasOwn(BY_RULE, finding.rule) ? BY_RULE[finding.rule] : undefined;
  return byRule ?? BY_CATEGORY[finding.category] ?? "Needs a look";
}
