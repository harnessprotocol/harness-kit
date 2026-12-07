import type { EnvRefDialect } from "../compile/env-refs.js";
import type { CompileSurfaceId, SurfaceId } from "../types.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { getSurface } from "../surfaces/registry.js";
import { COMPILE_SURFACE_IDS } from "../surfaces/types.js";
import type { ConfigStore, StoreFormatId, SurfaceDescriptor } from "../surfaces/types.js";

/**
 * Per-legacy-target path/binary/layout metadata. This is tool METADATA
 * (paths, required binaries, directory layout) — a different concern from
 * the `HarnessAdapter` behavior objects in registry.ts, so it lives here
 * rather than being folded into the adapter registry itself.
 *
 * `packages/core/src/compile/targets.ts` re-exports everything below as a
 * deprecated shim so existing callers (mcp-servers.ts, check.ts, the CLI,
 * the desktop app) keep working unchanged.
 */
export interface IntegrationTarget {
  id: CompileSurfaceId;
  label: string;
  /** CLI binary to check for tool availability (used by `harness doctor`). */
  requiredBinary?: string;
  /** Project-relative skills directory. null = uses plugin install system (claude-code). */
  skillsDir: string | null;
  /** Home-relative native skills directory used for personal catalog deployment. */
  globalSkillsDir: string;
  /** flat = skills/name/  nested = skills/owner/repo/name/ */
  layout: "flat" | "nested";
  /** Primary instruction file for this tool. */
  instructionFile: string | null;
  /** Project-level MCP config file. null = global-only or not applicable. */
  mcpConfigFile: string | null;
  mcpConfigFormat: "json" | "toml" | null;
  /** Root object key holding the server map in mcpConfigFile. Default "mcpServers". */
  mcpRootKey?: string;
  /** Env-reference spelling the tool resolves in mcpConfigFile. Default "plain" (`${NAME}`). */
  envRefDialect?: EnvRefDialect;
  /**
   * Tool reads skillsDir natively — no special deploy step needed beyond writing the file.
   * For tools that resolve skills directly from the directory rather than via install commands.
   */
  skillsReadDirect?: true;
}

/** The mcp store formats the compiler can serialize today (TOML is not supported). */
const COMPILE_MCP_FORMATS: Partial<Record<StoreFormatId, "json">> = {
  "json-mcpservers": "json",
  "json-opencode": "json",
};

/**
 * Whether the compiler can serialize this store, and the root key and env-ref
 * spelling it needs. The compiler writes plain JSON, so an `mcp-config` store
 * qualifies only in JSON/JSONC syntax with a one-segment root and an env-ref
 * dialect the compiler knows. A store gated by `writeWhen` never qualifies:
 * the compiler cannot evaluate the condition, so it takes the unconditional
 * store (Copilot's `.mcp.json` needs an experimental VS Code setting).
 */
function compileMcpStore(
  st: ConfigStore,
): { rootKey?: string; envRefDialect?: EnvRefDialect } | undefined {
  if (st.writeWhen !== undefined) return undefined;
  if (Object.prototype.hasOwnProperty.call(COMPILE_MCP_FORMATS, st.formatId)) {
    return {
      ...(st.shape?.rootKey !== undefined ? { rootKey: st.shape.rootKey } : {}),
      ...(st.shape?.envRefDialect !== undefined ? { envRefDialect: st.shape.envRefDialect } : {}),
    };
  }
  if (st.formatId === "mcp-config" && st.mcp !== undefined) {
    const syntax = st.syntax ?? "json";
    if (syntax !== "json" && syntax !== "jsonc") return undefined;
    if (st.mcp.root.length !== 1) return undefined;
    // The compiler writes Claude-shaped entries (a `type` field). A dialect
    // that keys the transport as `transport` (Devin) would receive entries it
    // does not read, so such a store is never a compile target.
    if (st.mcp.transport.field === "transport") return undefined;
    if (st.mcp.envRef !== "plain" && st.mcp.envRef !== "vscode") return undefined;
    // Defaults stay absent, as for a `json-mcpservers` store.
    return {
      ...(st.mcp.root[0] !== "mcpServers" ? { rootKey: st.mcp.root[0] } : {}),
      ...(st.mcp.envRef !== "plain" ? { envRefDialect: st.mcp.envRef } : {}),
    };
  }
  return undefined;
}

/**
 * Derive a compile target from a surface descriptor. Values come from the
 * surface's stores; the descriptor's `compile*` fields override only where
 * derivation cannot reproduce what the compiler writes today.
 */
export function targetFromSurface(s: SurfaceDescriptor): IntegrationTarget {
  const project = (kind: HarnessResourceKind) =>
    s.stores.find((st) => st.kind === kind && st.scope === "project");
  const user = (kind: HarnessResourceKind) =>
    s.stores.find((st) => st.kind === kind && st.scope === "user");

  const mcp = s.stores.find(
    (st) => st.kind === "mcp-server" && st.scope === "project" && compileMcpStore(st) !== undefined,
  );
  const mcpShape = mcp ? compileMcpStore(mcp) : undefined;
  const mcpFormat = mcpShape ? "json" : undefined;
  const requiredBinary =
    s.compileRequiredBinary ??
    (Array.isArray(s.requiredBinary) ? s.requiredBinary[0] : s.requiredBinary);

  const target: IntegrationTarget = {
    id: s.id as CompileSurfaceId,
    label: s.compileLabel ?? s.label,
    skillsDir: s.compileSkillsDir !== undefined ? s.compileSkillsDir : (project("skill")?.path ?? null),
    globalSkillsDir: s.compileGlobalSkillsDir ?? user("skill")?.path ?? "",
    layout: s.skillsLayout ?? "flat",
    instructionFile: s.compileInstructionFile ?? project("instructions")?.path ?? null,
    mcpConfigFile: mcp && mcpFormat ? mcp.path : null,
    mcpConfigFormat: mcp && mcpFormat ? mcpFormat : null,
  };
  if (requiredBinary !== undefined) target.requiredBinary = requiredBinary;
  if (mcp && mcpShape) {
    if (mcpShape.rootKey !== undefined) target.mcpRootKey = mcpShape.rootKey;
    if (mcpShape.envRefDialect !== undefined) target.envRefDialect = mcpShape.envRefDialect;
  }
  if (s.skillsReadDirect) target.skillsReadDirect = true;
  return target;
}

export const TARGETS: IntegrationTarget[] = COMPILE_SURFACE_IDS.map((id) =>
  targetFromSurface(getSurface(id)),
);

export function getTarget(id: SurfaceId): IntegrationTarget {
  const t = TARGETS.find((t) => t.id === id);
  if (!t) throw new Error(`Unknown target: ${id}`);
  return t;
}

/** All targets that share AGENTS.md as their instruction file. */
export const AGENTS_MD_TARGETS: CompileSurfaceId[] = TARGETS
  .filter((t) => t.instructionFile === "AGENTS.md")
  .map((t) => t.id);
