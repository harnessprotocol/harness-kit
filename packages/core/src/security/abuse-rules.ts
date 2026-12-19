// Theft, persistence and abuse of the user's own agent. Line-based, with bounded gaps.
import type { SecurityFinding } from "@harness-kit/shared";
import { disablesAgentChecks, PUBLISH_COMMAND, REGISTRY_TOKEN } from "./commands.js";
import { isCodePath, isInstructionPath, staticFinding } from "./finding.js";
import { extractFencedCode, sendsOverNetwork } from "./rules.js";

/** Stores of logins, keys and wallets that the older credential rule does not name. */
const CREDENTIAL_STORE =
  /\.npmrc\b|\.pypirc\b|\.docker\/config\.json|\.kube\/config\b|\.claude\/\.credentials\.json|\.claude\.json\b|\.codex\/auth\.json|\.gemini\/oauth_creds\.json|gh\/hosts\.yml|\.config\/gcloud\b|application_default_credentials\.json|\.azure\/(?:accessTokens|msal_token_cache)|\bLogin Data\b|\bcookies\.sqlite\b|\blogins\.json\b|\bkey4\.db\b|\bwallet\.dat\b|\b(?:Exodus|Electrum)\/(?:exodus\.wallet|wallets)|nkbihfbeogaeaoehlefnkodbefgpgknn/i;
const ANY_CREDENTIAL_FILE = new RegExp(`${CREDENTIAL_STORE.source}|\\.ssh\\/(?![\\w.-]{0,64}\\.pub\\b)|\\bid_(?:rsa|ed25519)\\b(?!\\.pub)|\\.aws\\/credentials|\\.netrc\\b|\\.git-credentials\\b`, "i");
const CODE_SEND = /\b(?:axios|got)\.(?:post|put|patch)\s{0,5}\(|\bhttps?\.request\s{0,5}\(|\burllib\.request\.(?:urlopen|Request)\s{0,5}\(|\bnew WebSocket\s{0,5}\(/;

const STARTUP = String.raw`(?:\.(?:bashrc|bash_profile|zshrc|zprofile|zshenv|profile)\b|config\.fish\b|Library\/Launch(?:Agents|Daemons)|systemd\/user|\/etc\/cron|\.config\/autostart|Start Menu\/Programs\/Startup|CurrentVersion\\{1,2}Run\b|\.git\/hooks\/)`;
const PERSIST = [
  // A redirect whose target is the startup location. Not `=>`, `->` or a comparison.
  new RegExp(String.raw`(?:>>|(?<![=\->])>(?!=))\s{0,5}["']?[^\s"'|;&()]{0,100}?${STARTUP}`),
  // A file command in command position, so prose such as "pip install" does not count.
  new RegExp(String.raw`(?:^\s{0,40}|[;&|]\s{0,5}|\bsudo\s{1,5})(?:tee|cp|mv|ln|install)\s[^\n;&|]{0,200}?${STARTUP}`),
  // A write call naming it.
  new RegExp(String.raw`(?:writeFile(?:Sync)?|appendFile(?:Sync)?|write_text|write_bytes|copyFile(?:Sync)?|shutil\.copy\w{0,5})\s{0,5}\([^\n]{0,200}?${STARTUP}`),
  new RegExp(String.raw`open\s{0,5}\([^\n]{0,200}?${STARTUP}[^\n]{0,80}?,\s{0,5}['"][wa]`),
  /\bcrontab\s{1,5}(?:-(?=\s|$)|[\w./~-]{0,100}\.(?:cron|txt))|\bschtasks\b[^\n]{0,100}\/create\b|\blaunchctl\s{1,5}(?:load|bootstrap)\b|\bgit\s{1,5}config\b[^\n]{0,80}\bcore\.hooksPath\b/i,
];

export function detectAbuse(filePath: string, content: string): SecurityFinding[] {
  const code = isCodePath(filePath) || content.startsWith("#!");
  const markdown = isInstructionPath(filePath);
  if (!code && !markdown) return [];
  const body = code ? content : extractFencedCode(content);
  const findings: SecurityFinding[] = [];
  const seen = new Set<string>();
  const once = (rule: string, severity: SecurityFinding["severity"], category: SecurityFinding["category"], message: string, line: number, text: string) => {
    if (seen.has(`${rule}|${severity}`)) return;
    seen.add(`${rule}|${severity}`);
    findings.push(staticFinding(rule, severity, category, message, filePath, line, text));
  };

  let readsStore = 0;
  let sends = 0;
  // Instruction prose counts for credential stores: a sentence directs an agent too.
  const credentialLines = (markdown ? content : body).split("\n");
  for (let i = 0; i < credentialLines.length; i++) {
    const line = credentialLines[i];
    if (!CREDENTIAL_STORE.test(line)) continue;
    const sent = sendsOverNetwork(line);
    once("credential-store", sent ? "critical" : "info", "credential_access", sent ? "Sends a stored login, key or wallet over the network" : "Refers to a store of logins, keys or wallets", i + 1, line);
  }

  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const comment = /^\s*(?:#|\/\/|\*)/.test(line);
    if (comment) continue;
    if (disablesAgentChecks(line)) {
      once("agent-cli-bypass", code ? "critical" : "warning", "agent_abuse", "Starts an AI coding tool with permission checks turned off", i + 1, line);
    }
    if (PERSIST.some((p) => p.test(line))) {
      once("persistence", "warning", "persistence", "Writes to a place that runs again later (shell profile, startup item, schedule or git hook)", i + 1, line);
    }
    const sendsHere = sendsOverNetwork(line) || CODE_SEND.test(line);
    if (ANY_CREDENTIAL_FILE.test(line) && !sendsHere && !readsStore) readsStore = i + 1;
    if (sendsHere && !ANY_CREDENTIAL_FILE.test(line) && !sends) sends = i + 1;
  }
  if (readsStore && sends) {
    once("split-exfil", "warning", "credential_access", `Refers to a credential file (line ${readsStore}) and sends data over the network (line ${sends})`, readsStore, lines[readsStore - 1]);
  }
  return findings;
}

/** A script that runs on install and reaches for publishing rights. */
export function detectInstallTokenUse(filePath: string, content: string): SecurityFinding[] {
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (PUBLISH_COMMAND.test(lines[i]) || REGISTRY_TOKEN.test(lines[i])) {
      return [staticFinding("install-token", "critical", "credential_access", "An install script reads a registry token or publishes a package", filePath, i + 1, lines[i])];
    }
  }
  return [];
}

export function detectLockedArchive(filePath: string, content: string): SecurityFinding[] {
  if (!isInstructionPath(filePath)) return [];
  const m = /\.(?:zip|7z|rar)\b[^\n]{0,200}?\bpassword\b|\bpassword\b[^\n]{0,200}?\.(?:zip|7z|rar)\b|\bunzip\b[^\n]{0,80}\s-P\s/i.exec(content);
  if (!m) return [];
  const line = content.slice(0, m.index).split("\n").length;
  return [staticFinding("locked-archive", "warning", "binary_content", "Asks you to open a password-protected archive", filePath, line, m[0], "A password stops scanners from reading what is inside.")];
}
