import { fromDialect as fromEnvRef, toDialect as toEnvRef } from "../compile/env-refs.js";
import type { EnvRefDialect } from "../compile/env-refs.js";
import type { McpServer } from "../types.js";
import { isRecord } from "../utils/is-record.js";

/**
 * How one harness spells an MCP server entry, as data (design.md §3). One
 * generic translator (`toDialect` / `fromDialect`) and one store format
 * (`mcp-config`) serve every surface; a new harness adds a dialect object,
 * not code.
 */
export type McpTransport = "stdio" | "http" | "sse" | "ws";

export interface McpDialect {
  /** Literal key path to the server map, e.g. ["mcpServers"] or ["mcp", "servers"]. */
  root: string[];
  transport: {
    /** Entry field naming the transport; null = inferred from url/command. */
    field: "type" | "transport" | null;
    /** Transport -> the spelling this harness writes (e.g. cline http -> "streamableHttp"). Missing = the transport's own name. */
    values: Partial<Record<McpTransport, string>>;
    /** Do not write the transport field for stdio entries. */
    omitForStdio?: boolean;
  };
  urlField: "url" | "serverUrl" | "httpUrl" | "uri";
  /** SSE servers use this URL field instead of `urlField` (gemini/qwen: SSE `url`, HTTP `httpUrl`). */
  sseUrlField?: string;
  /** Legacy URL fields read (never written) when `urlField` is absent (Devin `serverUrl`). */
  altUrlFields?: string[];
  command: "string+args" | "array";
  commandField?: "command" | "cmd";
  envField: "env" | "environment" | "envs";
  /** `${X}` plain, `${env:X}` vscode, `{env:X}` opencode, or literal only. */
  envRef: EnvRefDialect;
  /** How an entry is switched off. `invert: true` means the field holds "enabled". */
  disabled?: { field: "disabled" | "enabled"; invert: boolean };
  /** Transports the harness can run; a server outside this list is refused. */
  supports: McpTransport[];
  /** Fixed fields the harness requires on every entry (goose `enabled: true`); never overwrite a value already present. */
  extraFields?: Record<string, unknown>;
  /** The entry also carries its own key under this field (goose `name`); never overwrites a value already present. */
  nameField?: "name";
  /**
   * Entries whose transport field holds one of these values are not MCP
   * servers (goose `builtin`, `platform`): reads pass over them silently and
   * writes never replace them.
   */
  nonServerTypes?: string[];
}

/** Claude Code's `mcpServers` entry: `type` always written, plain `${NAME}` refs. */
export const CLAUDE_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: "type", values: { stdio: "stdio", http: "http", sse: "sse", ws: "ws" } },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http", "sse", "ws"],
};

/** VS Code's `servers` entry: Claude's shape with `${env:NAME}` refs. */
export const VSCODE_SERVERS_DIALECT: McpDialect = {
  ...CLAUDE_DIALECT,
  root: ["servers"],
  envRef: "vscode",
};

/**
 * Copilot's portable `mcpServers` entry (the VS Code workspace `.mcp.json` and
 * `~/.copilot/mcp-config.json`): `type` stdio|http|sse, plain `${NAME}` refs.
 * No websocket transport.
 */
export const COPILOT_PORTABLE_DIALECT: McpDialect = {
  ...CLAUDE_DIALECT,
  transport: { field: "type", values: { stdio: "stdio", http: "http", sse: "sse" } },
  supports: ["stdio", "http", "sse"],
};

/**
 * Copilot CLI's entry: the portable shape, but a local server's documented
 * `type` is "local". "stdio" is still read (the portable files use it).
 */
export const COPILOT_CLI_DIALECT: McpDialect = {
  ...COPILOT_PORTABLE_DIALECT,
  transport: { field: "type", values: { stdio: "local", http: "http", sse: "sse" } },
};

/**
 * OpenCode 1.x: server names sit directly under `mcp`; a local server is
 * `type: "local"` with a `command` array, a remote one `type: "remote"`;
 * `enabled: false` switches one off. OpenCode takes SSE through `remote` too.
 * The dialect file holds both shapes because C5 picks one per file at write
 * time (see `detectOpencodeShape`), which static store data cannot express.
 */
export const OPENCODE_V1_DIALECT: McpDialect = {
  root: ["mcp"],
  transport: { field: "type", values: { stdio: "local", http: "remote", sse: "remote" } },
  urlField: "url",
  command: "array",
  envField: "environment",
  envRef: "opencode",
  disabled: { field: "enabled", invert: true },
  supports: ["stdio", "http", "sse"],
};

/** OpenCode 2.x: the same entries under `mcp.servers`; `disabled: true` switches one off. */
export const OPENCODE_V2_DIALECT: McpDialect = {
  ...OPENCODE_V1_DIALECT,
  root: ["mcp", "servers"],
  disabled: { field: "disabled", invert: false },
};

/** pi's built-in MCP: `mcpServers`, no transport field, stdio and streamable HTTP only. */
export const PI_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: null, values: {} },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http"],
};

/** Gemini CLI `settings.json`: streamable HTTP is `httpUrl`, SSE is `url`; no transport field. */
export const GEMINI_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: null, values: {} },
  urlField: "httpUrl",
  sseUrlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http", "sse"],
};

/** Junie's `mcp.json`: `mcpServers` with the transport inferred from `command` or `url`. */
export const JUNIE_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: null, values: {} },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http"],
};

/**
 * Devin (Desktop and CLI): `mcpServers`; a remote entry names its transport in
 * `transport` (http or sse, never `type`), stdio carries none. `serverUrl` is
 * the legacy spelling of `url`: read, never written. `${env:NAME}` refs.
 */
export const DEVIN_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: "transport", values: { http: "http", sse: "sse" }, omitForStdio: true },
  urlField: "url",
  altUrlFields: ["serverUrl"],
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "vscode",
  supports: ["stdio", "http", "sse"],
};

/** Grok Build CLI `config.toml`: TOML `mcp_servers` tables, transport inferred, `${VAR}` refs. */
export const GROK_CLI_DIALECT: McpDialect = {
  root: ["mcp_servers"],
  transport: { field: null, values: {} },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http"],
};

/**
 * Antigravity `mcp_config.json`: `mcpServers`, remote servers use `serverUrl`
 * (`url` also reads) over streamable HTTP only, no transport field. The vendor
 * documents no variable interpolation, so references are never written.
 */
export const ANTIGRAVITY_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: null, values: {} },
  urlField: "serverUrl",
  altUrlFields: ["url"],
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "none",
  disabled: { field: "disabled", invert: false },
  supports: ["stdio", "http"],
};

/** Zed `context_servers`: `command`/`args`/`env` or `url`/`headers`, no transport field, no documented interpolation. */
export const ZED_DIALECT: McpDialect = {
  root: ["context_servers"],
  transport: { field: null, values: {} },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "none",
  supports: ["stdio", "http"],
};

/** Cline's `cline_mcp_settings.json`: `type` streamableHttp|sse for remote servers, none for stdio. */
export const CLINE_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: "type", values: { http: "streamableHttp", sse: "sse" }, omitForStdio: true },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "none",
  disabled: { field: "disabled", invert: false },
  supports: ["stdio", "http", "sse"],
};

/**
 * Goose `config.yaml` `extensions`: `type` stdio|streamable_http, `cmd`/`envs`,
 * remote `uri`, plus the `name` and `enabled` fields every entry carries.
 * SSE is no longer supported.
 */
export const GOOSE_DIALECT: McpDialect = {
  root: ["extensions"],
  transport: { field: "type", values: { stdio: "stdio", http: "streamable_http" } },
  urlField: "uri",
  command: "string+args",
  commandField: "cmd",
  envField: "envs",
  envRef: "none",
  disabled: { field: "enabled", invert: true },
  supports: ["stdio", "http"],
  extraFields: { enabled: true },
  nameField: "name",
  // "Supported extension types are builtin, platform, stdio, and streamable_http."
  // (https://goose-docs.ai/docs/guides/config-files)
  nonServerTypes: ["builtin", "platform"],
};

/** Kiro's `mcp.json`: `mcpServers`, no transport field, `${VAR}` refs, `disabled`. */
export const KIRO_DIALECT: McpDialect = {
  root: ["mcpServers"],
  transport: { field: null, values: {} },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  disabled: { field: "disabled", invert: false },
  supports: ["stdio", "http"],
};

/** Qwen Code `settings.json`: the Gemini CLI shape (`httpUrl` streamable HTTP, `url` SSE), `${VAR}` refs. */
export const QWEN_DIALECT: McpDialect = { ...GEMINI_DIALECT };

/** Amp `settings.json`: the single literal key `amp.mcpServers`; `url`/`headers`, `${VAR}` refs. */
export const AMP_DIALECT: McpDialect = {
  root: ["amp.mcpServers"],
  transport: { field: null, values: {} },
  urlField: "url",
  command: "string+args",
  commandField: "command",
  envField: "env",
  envRef: "plain",
  supports: ["stdio", "http"],
};

/** The dialect a legacy `shape: { rootKey, envRefDialect }` store described. */
export function dialectFromShape(shape: { rootKey?: string; envRefDialect?: EnvRefDialect } | undefined): McpDialect {
  return {
    ...CLAUDE_DIALECT,
    root: [shape?.rootKey ?? "mcpServers"],
    envRef: shape?.envRefDialect ?? "plain",
  };
}

/** A server needs a transport the harness cannot run (AC-22). */
export class UnsupportedTransportError extends Error {
  readonly transport: string;
  readonly surfaceLabel: string;
  constructor(transport: string, surfaceLabel: string) {
    super(`${surfaceLabel} does not support ${transport} MCP servers.`);
    this.name = "UnsupportedTransportError";
    this.transport = transport;
    this.surfaceLabel = surfaceLabel;
  }
}

const TRANSPORTS: readonly McpTransport[] = ["stdio", "http", "sse", "ws"];
const NETWORK_TRANSPORTS = new Set<string>(["http", "sse", "ws"]);

function commandKey(d: McpDialect): string {
  return d.commandField ?? "command";
}

function transportName(server: McpServer, d: McpDialect): string {
  return d.transport.values[server.transport] ?? server.transport;
}

function urlKeyFor(transport: McpTransport, d: McpDialect): string {
  return transport === "sse" && d.sseUrlField ? d.sseUrlField : d.urlField;
}

/** Every entry field `toDialect` owns: a rewrite replaces or drops these, and keeps the rest. */
function modeledFields(d: McpDialect): Set<string> {
  const fields = new Set<string>([commandKey(d), "args", d.envField, d.urlField, "headers"]);
  if (d.transport.field) fields.add(d.transport.field);
  if (d.sseUrlField) fields.add(d.sseUrlField);
  for (const alt of d.altUrlFields ?? []) fields.add(alt);
  return fields;
}

/**
 * Portable server -> the harness's native entry. With `existing`, fields
 * harness-kit does not model (OAuth blocks, `tools`, `autoApprove`, a
 * disabled flag) survive; modeled fields are overwritten, or dropped when the
 * new server no longer has them. Never emits null (TOML cannot hold one).
 */
export function toDialect(
  server: McpServer,
  d: McpDialect,
  existing?: Record<string, unknown>,
  surfaceLabel = "this harness",
  entryName?: string,
): Record<string, unknown> {
  if (!d.supports.includes(server.transport)) {
    throw new UnsupportedTransportError(server.transport, surfaceLabel);
  }
  const ref = (v: string) => toEnvRef(v, d.envRef);
  const refMap = (m: Record<string, string>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, ref(v)]));

  const fresh: Record<string, unknown> = {};
  if (d.transport.field && !(server.transport === "stdio" && d.transport.omitForStdio)) {
    fresh[d.transport.field] = transportName(server, d);
  }
  if (server.transport === "stdio") {
    if (d.command === "array") {
      fresh[commandKey(d)] = [server.command, ...(server.args ?? [])].map(ref);
    } else {
      fresh[commandKey(d)] = server.command;
      if (server.args) fresh.args = server.args.map(ref);
    }
    if (server.env) fresh[d.envField] = refMap(server.env);
  } else {
    fresh[urlKeyFor(server.transport, d)] = ref(server.url);
    if (server.headers) fresh.headers = refMap(server.headers);
  }

  const modeled = modeledFields(d);
  const result: Record<string, unknown> = {};
  // Keep the existing key order: replace modeled fields in place, drop the
  // ones the new server lacks, keep everything else untouched.
  for (const [key, value] of Object.entries(existing ?? {})) {
    if (!modeled.has(key)) result[key] = value;
    else if (key in fresh) result[key] = fresh[key];
  }
  for (const [key, value] of Object.entries(fresh)) {
    if (!(key in result)) result[key] = value;
  }
  for (const [key, value] of Object.entries(d.extraFields ?? {})) {
    if (!(key in result)) result[key] = value;
  }
  if (d.nameField && entryName !== undefined && !(d.nameField in result)) result[d.nameField] = entryName;
  return result;
}

function reverseTransportValue(raw: string, d: McpDialect): string {
  for (const t of TRANSPORTS) {
    if (d.transport.values[t] === raw) return t;
  }
  return raw;
}

function stringRecord(value: unknown, ref: (v: string) => string): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, typeof v === "string" ? ref(v) : (v as string)]),
  );
}

/**
 * The harness's native entry -> portable server, or null when the entry lacks
 * what its transport needs (the caller records a skip with a reason). An
 * explicit transport field wins; without one, `command` means stdio and a URL
 * means a remote server.
 */
export function fromDialect(entry: Record<string, unknown>, d: McpDialect): McpServer | null {
  const ref = (v: string) => fromEnvRef(v, d.envRef);
  const cmdKey = commandKey(d);
  const rawCommand = entry[cmdKey];
  const hasCommand = Array.isArray(rawCommand) ? rawCommand.length > 0 : typeof rawCommand === "string" && rawCommand !== "";
  const urlKeys = [d.urlField, ...(d.sseUrlField ? [d.sseUrlField] : []), ...(d.altUrlFields ?? [])];
  const firstUrl = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const v = entry[key];
      if (typeof v === "string" && v !== "") return v;
    }
    return undefined;
  };

  const typeField = d.transport.field ? entry[d.transport.field] : undefined;
  let transport: string;
  if (typeof typeField === "string") {
    transport = reverseTransportValue(typeField, d);
  } else if (hasCommand) {
    transport = "stdio";
  } else if (d.sseUrlField && typeof entry[d.sseUrlField] === "string" && entry[d.urlField] === undefined) {
    transport = "sse";
  } else if (firstUrl(urlKeys) !== undefined) {
    transport = "http";
  } else {
    transport = "stdio";
  }

  if (transport === "stdio") {
    if (!hasCommand) return null;
    let command: string;
    let args: unknown[] | undefined;
    if (Array.isArray(rawCommand)) {
      [command, ...args] = rawCommand.map((v) => (typeof v === "string" ? ref(v) : String(v)));
      if (args.length === 0) args = undefined;
    } else {
      command = rawCommand as string;
      args = Array.isArray(entry.args)
        ? entry.args.map((a) => (typeof a === "string" ? ref(a) : a))
        : undefined;
    }
    const env = stringRecord(entry[d.envField], ref);
    return {
      transport: "stdio",
      command,
      ...(args ? { args: args as string[] } : {}),
      ...(env ? { env } : {}),
    };
  }

  // Any non-stdio type carrying a URL is remote; known names keep theirs,
  // other spellings (streamable-http) read as http.
  const known = NETWORK_TRANSPORTS.has(transport) ? (transport as "http" | "sse" | "ws") : "http";
  const preferred = known === "sse" && d.sseUrlField ? d.sseUrlField : d.urlField;
  const url = firstUrl([preferred, ...urlKeys.filter((k) => k !== preferred)]);
  if (url === undefined) return null;
  const headers = stringRecord(entry.headers, ref);
  return { transport: known, url: ref(url), ...(headers ? { headers } : {}) };
}

/** Whether the entry is one of the dialect's non-MCP extension types. */
export function isNonServerEntry(entry: Record<string, unknown>, d: McpDialect): boolean {
  const field = d.transport.field;
  if (!field || !d.nonServerTypes) return false;
  const value = entry[field];
  return typeof value === "string" && d.nonServerTypes.includes(value);
}

/** Whether the entry is switched off, by the dialect's `disabled` field (both polarities). */
export function isEntryDisabled(entry: Record<string, unknown>, d: McpDialect): boolean {
  if (!d.disabled) return false;
  const value = entry[d.disabled.field];
  if (typeof value !== "boolean") return false;
  return d.disabled.invert ? !value : value;
}
