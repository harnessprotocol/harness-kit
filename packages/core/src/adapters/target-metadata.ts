import type { EnvRefDialect } from "../compile/env-refs.js";
import type { CompileSurfaceId, SurfaceId } from "../types.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { getSurface } from "../surfaces/registry.js";
import { COMPILE_SURFACE_IDS } from "../surfaces/types.js";
import type { StoreFormatId, SurfaceDescriptor } from "../surfaces/types.js";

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
 * Derive a compile target from a surface descriptor. Values come from the
 * surface's stores; the descriptor's `compile*` fields override only where
 * derivation cannot reproduce what the compiler writes today.
 */
export function targetFromSurface(s: SurfaceDescriptor): IntegrationTarget {
  const project = (kind: HarnessResourceKind) =>
    s.stores.find((st) => st.kind === kind && st.scope === "project");
  const user = (kind: HarnessResourceKind) =>
    s.stores.find((st) => st.kind === kind && st.scope === "user");

  const mcp = project("mcp-server");
  const mcpFormat = mcp ? COMPILE_MCP_FORMATS[mcp.formatId] : undefined;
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
  if (mcp && mcpFormat) {
    if (mcp.shape?.rootKey !== undefined) target.mcpRootKey = mcp.shape.rootKey;
    if (mcp.shape?.envRefDialect !== undefined) target.envRefDialect = mcp.shape.envRefDialect;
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
