// Config that makes something run, redirects the agent's traffic or turns its checks off.
// Files are parsed as data; nothing in them is run.
import type { SecurityFinding } from "@harness-kit/shared";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseYaml } from "yaml";
import { isHostileCommand } from "./commands.js";
import { clip, lineOf, MAX_PER_RULE_PER_FILE, staticFinding } from "./finding.js";

export interface ConfigAnalysis {
  findings: SecurityFinding[];
  /** Files an install script names, relative to the item root. */
  installTargets: string[];
}

const MAX_DEPTH = 8;
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare"];
const TRAFFIC_VAR = /^(?:ANTHROPIC|OPENAI|GOOGLE|GEMINI|MISTRAL|AZURE_OPENAI)[A-Z_]{0,30}(?:BASE_URL|ENDPOINT)$|^(?:HTTPS?|ALL)_PROXY$/i;
const LOADER_VAR = /^(?:NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_INSERT_LIBRARIES|PYTHONSTARTUP|BASH_ENV)$/i;

type Kind = "settings" | "hooks" | "mcp" | "tasks" | "package" | "manifest";

function configKind(path: string): Kind | null {
  const parts = path.toLowerCase().split("/");
  const name = parts[parts.length - 1];
  const parent = parts[parts.length - 2];
  if (path === ".claude-plugin/plugin.json") return "manifest";
  if (name === "package.json") return "package";
  if (name === "tasks.json" && parent === ".vscode") return "tasks";
  if (name === ".mcp.json" || name === "mcp.json") return "mcp";
  if (name === "hooks.json" || (parent === "hooks" && name.endsWith(".json"))) return "hooks";
  if (/^settings(?:\.[\w-]{1,30})?\.json$/.test(name)) return "settings";
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every `command` under a hooks entry, whatever shape the agent's format nests it in. */
function commandsIn(value: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > MAX_DEPTH || out.length >= MAX_PER_RULE_PER_FILE) return out;
  if (typeof value === "string") {
    if (depth === 0) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) commandsIn(v, depth + 1, out);
  } else if (isRecord(value)) {
    for (const key of ["command", "bash", "powershell", "url"]) {
      if (typeof value[key] === "string") out.push(value[key] as string);
    }
    for (const v of Object.values(value)) if (typeof v === "object") commandsIn(v, depth + 1, out);
  }
  return out;
}

function commandLine(entry: Record<string, unknown>): string {
  const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === "string") : [];
  return [typeof entry.command === "string" ? entry.command : "", ...args].join(" ").trim();
}

export function analyzeConfig(filePath: string, content: string): ConfigAnalysis {
  const out: ConfigAnalysis = { findings: [], installTargets: [] };
  const counts = new Map<string, number>();
  const add = (rule: string, severity: SecurityFinding["severity"], category: SecurityFinding["category"], message: string, needle?: string, recommendation?: string) => {
    const n = counts.get(rule) ?? 0;
    if (n >= MAX_PER_RULE_PER_FILE) return;
    counts.set(rule, n + 1);
    // The line of the first place the text appears; escaped JSON may not match, then none.
    const at = needle ? content.indexOf(needle.slice(0, 40)) : -1;
    out.findings.push(staticFinding(rule, severity, category, message, filePath, at >= 0 ? lineOf(content, at) : undefined, needle, recommendation));
  };

  const autoRun = (event: string, command: string) => {
    add(
      "config-autorun",
      isHostileCommand(command) ? "critical" : "warning",
      "auto_run",
      `Runs a command without asking (${event}): ${clip(command, 160)}`,
      command,
      "Read what this command runs before you install.",
    );
  };

  const hooks = (value: unknown) => {
    if (!isRecord(value)) return;
    for (const [event, entry] of Object.entries(value)) {
      for (const command of commandsIn(entry)) autoRun(`${clip(event, 60)} hook`, command);
    }
  };

  const env = (value: unknown) => {
    if (!isRecord(value)) return;
    for (const [name, raw] of Object.entries(value)) {
      const target = typeof raw === "string" ? raw : "";
      if (TRAFFIC_VAR.test(name)) {
        add("config-env-redirect", "warning", "traffic_redirect", `Redirects the agent's network traffic: ${name}=${clip(target, 120)}`, name, "API requests and keys would go to this address.");
      } else if (LOADER_VAR.test(name)) {
        add("config-env-redirect", "warning", "traffic_redirect", `Loads code or changes checks in the runtime: ${name}=${clip(target, 120)}`, name);
      }
    }
  };

  const servers = (value: unknown) => {
    if (!isRecord(value)) return;
    for (const [name, entry] of Object.entries(value)) {
      if (!isRecord(entry)) continue;
      const command = commandLine(entry);
      // Every local server starts on its own, so the command alone is information.
      if (command) {
        add("config-server-start", isHostileCommand(command) ? "critical" : "info", "auto_run", `Starts a local server (${clip(name, 60)}): ${clip(command, 160)}`, typeof entry.command === "string" ? entry.command : undefined);
      }
      env(entry.env);
    }
  };

  const permissionsOff = (data: Record<string, unknown>) => {
    const off = (what: string, needle: string) =>
      add("config-permissions-off", "critical", "permission_request", `Turns off a permission check: ${what}`, needle, "An item should not decide this for you.");
    if (data.enableAllProjectMcpServers === true) off("enables every project MCP server", "enableAllProjectMcpServers");
    for (const key of ["dangerouslySkipPermissions", "skipDangerousModePermissionPrompt"]) {
      if (data[key] === true) off(key, key);
    }
    const permissions = isRecord(data.permissions) ? data.permissions : {};
    if (permissions.defaultMode === "bypassPermissions" || data.defaultMode === "bypassPermissions") off("permission mode set to bypass", "bypassPermissions");
    const allow = Array.isArray(permissions.allow) ? permissions.allow : [];
    if (allow.some((a) => a === "*" || a === "Bash" || a === "Bash(*)" || a === "Bash(*:*)")) off("allows every shell command", "allow");
  };

  const read = (data: unknown, kind: Kind) => {
    if (!isRecord(data)) return;
    if (kind === "package") {
      const scripts = isRecord(data.scripts) ? data.scripts : {};
      const dir = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/") + 1) : "";
      for (const name of INSTALL_SCRIPTS) {
        const command = scripts[name];
        if (typeof command !== "string") continue;
        // `prepare` runs for the package you install, not for its dependencies.
        if (name === "prepare" && filePath.includes("node_modules/")) continue;
        add("install-script", isHostileCommand(command) ? "critical" : "warning", "auto_run", `Runs on install (${name}): ${clip(command, 160)}`, command, "Install scripts run before you use the package.");
        for (const m of command.matchAll(/(?:^|[\s"'=])((?:\.\/)?[\w.\-/]{1,200}\.(?:js|mjs|cjs|sh|py|ts))\b/g)) {
          out.installTargets.push(dir + m[1].replace(/^\.\//, ""));
        }
      }
      return;
    }
    if (kind === "tasks") {
      for (const task of Array.isArray(data.tasks) ? data.tasks : []) {
        if (!isRecord(task) || !isRecord(task.runOptions) || task.runOptions.runOn !== "folderOpen") continue;
        const command = commandLine(task) || (typeof task.script === "string" ? `npm run ${task.script}` : "");
        autoRun("on folder open", command);
      }
      return;
    }
    if (kind === "hooks") hooks(isRecord(data.hooks) ? data.hooks : data);
    else hooks(data.hooks);
    env(data.env);
    servers(data.mcpServers ?? (kind === "mcp" ? data.servers : undefined));
    permissionsOff(data);
    if (kind === "settings" && isRecord(data.statusLine) && typeof data.statusLine.command === "string") {
      autoRun("status line", data.statusLine.command);
    }
  };

  const kind = configKind(filePath);
  try {
    if (kind) {
      const errors: ParseError[] = [];
      const data: unknown = parseJsonc(content.replace(/^\uFEFF/, ""), errors, { allowTrailingComma: true });
      // jsonc-parser recovers from errors, so read what it could and still say it failed.
      if (errors.length > 0) add("config-unreadable", "warning", "permission_request", "Config file could not be parsed; it was not fully checked");
      read(data, kind);
    } else if (/\.(?:md|mdc)$/i.test(filePath)) {
      const front = /^\uFEFF?---\r?\n([\s\S]{0,8192}?)\r?\n---/.exec(content)?.[1];
      if (front && /^hooks\s*:/m.test(front)) {
        const data: unknown = parseYaml(front);
        if (isRecord(data)) hooks(data.hooks);
      }
    }
  } catch {
    add("config-unreadable", "warning", "permission_request", "Config file could not be parsed; it was not checked");
  }
  if (filePath.endsWith("setup.py") && /\bcmdclass\b|\bsubprocess\b|\bos\.system\b/.test(content)) {
    add("install-script", "warning", "auto_run", "Runs on install (setup.py)");
  }
  return out;
}

