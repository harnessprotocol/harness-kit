// The OWASP Agentic Skills Top 10 (AST) and MCP Top 10 entries each check answers to.
import type { SecurityFinding } from "@harness-kit/shared";

const BY_RULE: Record<string, string[]> = {
  "config-autorun": ["AST01", "MCP05"],
  "config-server-start": ["AST03", "MCP09"],
  "config-env-redirect": ["AST01", "MCP10"],
  "config-permissions-off": ["AST03", "MCP02"],
  "config-unreadable": ["AST08"],
  "install-script": ["AST02", "MCP04"],
  "hidden-unicode": ["AST05", "MCP03"],
  "hidden-comment": ["AST05", "MCP06"],
  "terminal-escape": ["AST05", "MCP06"],
  "agent-cli-bypass": ["AST01", "MCP02"],
  "credential-store": ["AST01", "MCP01"],
  "split-exfil": ["AST01", "MCP01"],
  "install-token": ["AST02", "MCP04"],
  persistence: ["AST01", "MCP05"],
  "binary-file": ["AST02", "MCP04"],
  "locked-archive": ["AST01", "MCP04"],
};

const BY_CATEGORY: Record<string, string[]> = {
  external_url: ["AST05"],
  env_var_exfiltration: ["AST01", "MCP01"],
  filesystem_access: ["AST03", "MCP02"],
  suspicious_script: ["AST01", "MCP05"],
  permission_request: ["AST03", "MCP02"],
  network_access: ["AST03"],
  agent_instruction: ["AST01", "MCP06"],
};

export function withStandards(finding: SecurityFinding): SecurityFinding {
  const standards = (finding.rule && BY_RULE[finding.rule]) || BY_CATEGORY[finding.category];
  return standards ? { ...finding, standards } : finding;
}

/**
 * Static checks whose flag rate on a sample of listed items has been read. Until a check is
 * here, its findings on listed items are information only. Add a rule id after measuring it.
 */
export const MEASURED_RULES: ReadonlySet<string> = new Set<string>();
