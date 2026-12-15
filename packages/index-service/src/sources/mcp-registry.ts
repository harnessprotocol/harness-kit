import { REPO_RE } from "./common.js";
import { cleanText } from "../text.js";

// Confirmed against https://registry.modelcontextprotocol.io/openapi.yaml (GET /v0/servers):
// query: cursor, limit (max 100), version=latest, updated_since (RFC 3339; implies deleted entries),
// include_deleted; response: { servers: [{ server, _meta }], metadata: { count, nextCursor? } }.
// _meta["io.modelcontextprotocol.registry/official"] holds status (active, deprecated, deleted),
// statusChangedAt and an optional statusMessage.
const BASE = "https://registry.modelcontextprotocol.io/v0/servers";

export interface McpServerRecord {
  id: string;
  name: string;
  description: string;
  repo?: string;
  /** Opaque registry JSON, interpreted later. */
  packages: unknown;
  /** Opaque registry JSON, interpreted later. */
  remotes: unknown;
  /** The registry's lifecycle status; "active" when the entry gives none. */
  status: string;
  statusChangedAt?: string;
  /** The registry's reason for a status change, when it gave one. Third-party text. */
  statusMessage?: string;
}

export interface McpFetchOptions {
  /** Only entries changed at or after this time (RFC 3339). The registry then includes deleted ones. */
  updatedSince?: string;
  /** Include entries the registry marks deleted. */
  includeDeleted?: boolean;
}

const OFFICIAL_META = "io.modelcontextprotocol.registry/official";
const STATUS_MESSAGE_MAX = 300;

function officialMeta(entry: Record<string, unknown>): { status: string; statusChangedAt?: string; statusMessage?: string } {
  const meta = entry._meta && typeof entry._meta === "object" ? (entry._meta as Record<string, unknown>)[OFFICIAL_META] : undefined;
  const m = meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {};
  const status = typeof m.status === "string" && /^[a-z]{1,20}$/.test(m.status) ? m.status : "active";
  const changed = typeof m.statusChangedAt === "string" && !Number.isNaN(Date.parse(m.statusChangedAt)) ? new Date(m.statusChangedAt).toISOString() : undefined;
  const message = typeof m.statusMessage === "string" ? cleanText(m.statusMessage).trim().slice(0, STATUS_MESSAGE_MAX) : "";
  return { status, ...(changed ? { statusChangedAt: changed } : {}), ...(message ? { statusMessage: message } : {}) };
}

export interface McpPage {
  servers: McpServerRecord[];
  next?: string;
  /** Entries dropped because they did not have the expected shape. */
  skipped: number;
}

/**
 * The entry's declared GitHub repo, served only when the registry name proves the owner:
 * `io.github.<owner>/...` with the repo under that same owner (case-insensitive). Any other
 * entry could point at someone else's repo, so its declaration is dropped.
 */
function githubRepo(name: string, repository: unknown): string | undefined {
  const owner = /^io\.github\.([^/]+)\//i.exec(name)?.[1];
  if (owner === undefined) return undefined;
  const repo = declaredRepo(repository);
  return repo !== undefined && repo.split("/")[0]!.toLowerCase() === owner.toLowerCase() ? repo : undefined;
}

function declaredRepo(repository: unknown): string | undefined {
  if (!repository || typeof repository !== "object") return undefined;
  const url = (repository as Record<string, unknown>).url;
  if (typeof url !== "string") return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "github.com") return undefined;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return undefined;
    const repo = `${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
    return REPO_RE.test(repo) ? repo : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchMcpRegistry(
  fetchFn: typeof globalThis.fetch,
  cursor?: string,
  signal?: AbortSignal,
  timeoutMs = 15_000,
  options: McpFetchOptions = {},
): Promise<McpPage> {
  const url = new URL(BASE);
  url.searchParams.set("limit", "100");
  url.searchParams.set("version", "latest");
  if (options.updatedSince) url.searchParams.set("updated_since", options.updatedSince);
  if (options.includeDeleted) url.searchParams.set("include_deleted", "true");
  if (cursor) url.searchParams.set("cursor", cursor);
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetchFn(url.toString(), {
    headers: { Accept: "application/json" },
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`MCP registry returned ${res.status}`);
  }
  const body: unknown = await res.json();
  const list = body && typeof body === "object" ? (body as Record<string, unknown>).servers : undefined;
  if (!Array.isArray(list)) throw new Error("MCP registry response has an unexpected shape");

  const servers: McpServerRecord[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const entry of list) {
    const s = entry && typeof entry === "object" ? (entry as Record<string, unknown>).server : undefined;
    const r = s && typeof s === "object" ? (s as Record<string, unknown>) : undefined;
    const name = r && typeof r.name === "string" ? cleanText(r.name).trim() : "";
    if (!r || name === "" || typeof r.description !== "string" || seen.has(name)) {
      skipped++;
      continue;
    }
    seen.add(name);
    const repo = githubRepo(name, r.repository);
    servers.push({
      id: `mcp:${name}`,
      name,
      description: cleanText(r.description),
      ...(repo ? { repo } : {}),
      packages: r.packages ?? null,
      remotes: r.remotes ?? null,
      ...officialMeta(entry as Record<string, unknown>),
    });
  }
  const meta = (body as Record<string, unknown>).metadata;
  const nc = meta && typeof meta === "object" ? (meta as Record<string, unknown>).nextCursor : undefined;
  return { servers, ...(typeof nc === "string" && nc !== "" ? { next: nc } : {}), skipped };
}
