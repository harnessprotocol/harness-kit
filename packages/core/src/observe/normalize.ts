import type { HarnessResourceKind } from "../portability/types.js";
import type { StoreFormatId, SurfaceId, SurfaceScope } from "../surfaces/types.js";
import { digestValue } from "../portability/resource-model.js";
import { looksLikeSecret, sanitizeCommandArgs, sanitizeUrl } from "../portability/secrets.js";
import { isRecord } from "../utils/is-record.js";
import { fromDialect } from "../compile/env-refs.js";
import { syncedInstructionsContent } from "../compile/markers.js";
import type { ObservedResource, SurfaceObservation } from "./observe-surface.js";
import type { InstructionsStoreValue, SkillStoreValue } from "./read-store.js";
import type { PluginStoreValue } from "../codecs/plugin-shapes.js";

/**
 * Cross-surface resource normalization, identity, and digests (design.md §3,
 * Task 9): turn raw ObservedResources into NormalizedResources whose
 * canonical form — and therefore digest — is the same for the same logical
 * resource regardless of which surface stored it and in what shape.
 *
 * Contracts:
 * - Pure functions, no IO of any kind.
 * - canonicalForm is JSON-serializable and secret-sanitized: values that
 *   look like credential material are replaced by the fixed placeholder
 *   "<secret>", so rotating a secret never changes a digest while renaming
 *   the key that holds it does.
 * - Determinism: digestValue()'s stableSerialize already deep-sorts object
 *   keys, so digests are key-order independent even without our sorting.
 *   The canonicalizers still sort keys explicitly so canonicalForm itself
 *   (not just its digest) is deterministic for callers that display or
 *   diff it; the digest layer is the load-bearing guarantee.
 */

/** Fixed placeholder for values that look like credential material. */
export const SECRET_PLACEHOLDER = "<secret>";

export interface NormalizedResource {
  surface: SurfaceId;
  kind: HarnessResourceKind;
  /** Original, case-preserved name as observed (display form; identityKey
   * holds the case-collapsed join key). For `instructions` it is the
   * per-scope row name, not the file name (see `instructionsRowName`). */
  name: string;
  /**
   * `${kind}:${name.toLowerCase().trim()}` — cross-surface identity. The
   * case-collapsing means two case-differing names in the SAME file share
   * an identityKey; whether that is a collision or the same resource is a
   * Task 10 (gaps/diffs) decision, not made here.
   */
  identityKey: string;
  scope: SurfaceScope;
  /** Kind-specific, secret-sanitized, JSON-serializable canonical shape. */
  canonicalForm: unknown;
  /** digestValue(canonicalForm) — equal iff the logical content is equal. */
  digest: string;
  provenance: { file: string; formatId: StoreFormatId };
  needsConfirmation?: true;
  /** See `ObservedResource.linked`. */
  linked?: true;
  /** See `ObservedResource.off`. Not part of the canonical form: off is not different content. */
  off?: true;
}

// ── shared helpers ──────────────────────────────────────────────

/**
 * Normalize text content: CRLF → LF, trailing whitespace stripped per line,
 * trailing newlines trimmed. The same skill or instruction file checked out
 * with different line endings digests identically. Note: stripping per-line
 * trailing whitespace deliberately erases markdown hard-breaks (two trailing
 * spaces) — a hard-break-only difference is treated as not semantic here.
 */
function normalizeText(content: string): string {
  return content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
}

/**
 * Deep-canonicalize an arbitrary JSON-ish value: object keys sorted, arrays
 * kept in order, `undefined` entries dropped (JSON round-trip stability),
 * and every string leaf passed through the secret-placeholder check against
 * the key it lives under.
 */
function deepCanonical(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    return looksLikeSecret(key, value) ? SECRET_PLACEHOLDER : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepCanonical(item, key));
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const childKey of Object.keys(value).sort()) {
      const child = value[childKey];
      if (child === undefined) continue;
      result[childKey] = deepCanonical(child, childKey);
    }
    return result;
  }
  return value;
}

/**
 * Sort a string map's keys and placeholder secret-looking values. Non-string
 * values (nested objects/arrays smuggled into env/headers) are routed
 * through deepCanonical so secret strings inside them still get the
 * placeholder pass instead of passing through verbatim.
 */
function canonicalStringMap(map: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(map).sort()) {
    const value = map[key];
    if (value === undefined) continue;
    result[key] =
      typeof value === "string"
        ? looksLikeSecret(key, value)
          ? SECRET_PLACEHOLDER
          : value
        : deepCanonical(value, key);
  }
  return result;
}

/**
 * Sensitive query-parameter name tokens: a param name is sensitive when,
 * split on non-alphanumerics (`_`, `-`, `.` all act as separators), any
 * token is in this set. Token matching keeps `keyspace`, `region`,
 * `author` etc. non-sensitive while catching `api_key`, `access-token`,
 * `apiKey`, `X-Signature`, …
 */
// ── kind-specific canonicalizers ────────────────────────────────

type Canonicalizer = (value: unknown) => unknown;

/**
 * mcp-server canonical form:
 * `{ transport, command?, args?, env?, url?, headers?, bearerTokenEnvVar?, unexpandedReferences?, enabled? }`
 * - transport made EXPLICIT: implicit-stdio shapes (claude's `{command,...}`
 *   with no transport/type key) canonicalize to `transport: "stdio"`, so the
 *   same server captured from `.claude.json` and `.cursor/mcp.json` digests
 *   identically.
 * - `args` kept IN ORDER — argument order is semantic for commands — with
 *   inline secrets sanitized per element (see sanitizeCommandArgs), and
 *   `url` has its userinfo and sensitive/credential-shaped query values
 *   placeholdered (see sanitizeUrl) — host, path, and param names stay
 *   verbatim.
 * - `env`/`headers` keys sorted; values that look like secrets become the
 *   fixed placeholder (rotation is not a diff), everything else kept
 *   verbatim (a PORT=5432 change IS a real diff).
 * - provenance-only fields (source, version, integrity) and anything else
 *   unrecognized are dropped; `enabled: false` is KEPT (semantic), and
 *   `bearerTokenEnvVar` is kept — it names a variable, not a secret value.
 *
 * The field whitelist here is paired with reverseTranslateServer
 * (import/read-mcp.ts) and the toml-codex/json-opencode codecs as the
 * upstream filters: everything those readers emit semantically is either
 * whitelisted here or provenance-only by design.
 */
function canonicalizeMcpServer(raw: unknown): unknown {
  if (!isRecord(raw)) return deepCanonical(raw);
  const value = unifyEnvRefs(raw);

  const explicit = value.transport ?? value.type;
  const transport =
    typeof explicit === "string"
      ? explicit
      : typeof value.url === "string" && typeof value.command !== "string"
        ? "http"
        : "stdio";

  const result: Record<string, unknown> = { transport };
  if (typeof value.command === "string") result.command = value.command;
  if (Array.isArray(value.args)) {
    result.args = sanitizeCommandArgs(
      value.args.map((arg) => (typeof arg === "string" ? arg : String(arg))),
      SECRET_PLACEHOLDER,
    );
  }
  if (isRecord(value.env)) result.env = canonicalStringMap(value.env);
  if (typeof value.url === "string") result.url = sanitizeUrl(value.url, SECRET_PLACEHOLDER);
  if (isRecord(value.headers)) result.headers = canonicalStringMap(value.headers);
  if (typeof value.bearerTokenEnvVar === "string") result.bearerTokenEnvVar = value.bearerTokenEnvVar;
  if (Array.isArray(value.unexpandedReferences)) result.unexpandedReferences = value.unexpandedReferences.map(String);
  if (value.enabled === false) result.enabled = false;
  return result;
}

/**
 * Rewrite `${env:NAME}` to `${NAME}` in every string a server reads, so a
 * Cursor/VS Code entry and the same entry on another surface digest alike.
 */
function unifyEnvRefs(server: Record<string, unknown>): Record<string, unknown> {
  const str = (v: unknown) => (typeof v === "string" ? fromDialect(v) : v);
  const map = (m: unknown) =>
    isRecord(m) ? Object.fromEntries(Object.entries(m).map(([k, v]) => [k, str(v)])) : m;
  return {
    ...server,
    ...(Array.isArray(server.args) ? { args: server.args.map(str) } : {}),
    ...(server.env !== undefined ? { env: map(server.env) } : {}),
    ...(server.headers !== undefined ? { headers: map(server.headers) } : {}),
    ...(server.url !== undefined ? { url: str(server.url) } : {}),
  };
}

/**
 * skill canonical form: `{ name, content }` — name from frontmatter (already
 * resolved by the reader), content whitespace-normalized. Directory layout,
 * skillPath, and description (already inside the content's frontmatter) are
 * excluded, so the same skill in `.claude/skills` and `.agents/skills`
 * digests identically.
 */
function canonicalizeSkill(value: unknown): unknown {
  if (!isRecord(value)) return deepCanonical(value);
  const skill = value as Partial<SkillStoreValue>;
  return {
    name: typeof skill.name === "string" ? skill.name : "",
    content: typeof skill.content === "string" ? normalizeText(skill.content) : "",
  };
}

/**
 * instructions canonical form: `{ content }`, whitespace-normalized.
 * Identity is per scope (`instructionsRowName`), set in `normalizeResource`;
 * the content here feeds the digest and the diff between surfaces.
 */
function canonicalizeInstructions(value: unknown): unknown {
  if (!isRecord(value)) return deepCanonical(value);
  const instructions = value as Partial<InstructionsStoreValue>;
  return {
    // The whole file counts, with only the `harness:sync` marker lines removed:
    // they are Harness Kit's bookkeeping, but text inside and outside a block
    // is the user's instructions, and a difference in either is a difference.
    content:
      typeof instructions.content === "string"
        ? normalizeText(syncedInstructionsContent(instructions.content))
        : "",
  };
}

/**
 * plugin canonical form: `{ marketplace, name, enabled }` (AC-4).
 *
 * Deliberately NARROW. `version` and `revision` are excluded because
 * surfaces disagree about whether they record them at all — Claude Code
 * stores a version and a commit sha, Codex stores neither — so digesting
 * them would report a content diff on every plugin installed on both,
 * drowning real signal. Install paths and timestamps are excluded for the
 * same reason skillPath is: they are machine facts, not resource content
 * (and an installPath carries the machine owner's username).
 *
 * Version drift IS a real signal; it belongs to the recommendation layer,
 * which can compare only where both sides report a version, rather than to
 * a digest that must be equal-iff-equivalent across surfaces.
 */
function canonicalizePlugin(value: unknown): unknown {
  if (!isRecord(value)) return deepCanonical(value);
  const plugin = value as Partial<PluginStoreValue>;
  return {
    enabled: plugin.enabled !== false,
    marketplace: typeof plugin.marketplace === "string" ? plugin.marketplace : "",
    name: typeof plugin.name === "string" ? plugin.name : "",
  };
}

/** hook canonical form. Tools spell one event `PreToolUse` or `preToolUse`; rows already join on that. */
function canonicalizeHook(value: unknown): unknown {
  if (!isRecord(value)) return deepCanonical(value);
  return deepCanonical({ ...value, event: String(value.event).toLowerCase() });
}

/** subagent canonical form: `{ name, description, instructions }`, whitespace-normalized. */
function canonicalizeSubagent(value: unknown): unknown {
  if (!isRecord(value)) return deepCanonical(value);
  const text = (field: unknown) => (typeof field === "string" ? normalizeText(field).trim() : "");
  return {
    description: text(value.description),
    instructions: text(value.instructions),
    name: text(value.name).toLowerCase(),
  };
}

/** Default: deep key-sort + secret-placeholder pass over the raw value. */
function canonicalizeGeneric(value: unknown): unknown {
  return deepCanonical(value);
}

/**
 * Exhaustive canonicalizer table (repo idiom, cf. EXECUTORS in
 * read-store.ts): adding a HarnessResourceKind member without a
 * canonicalizer fails to compile.
 */
const CANONICALIZERS: Record<HarnessResourceKind, Canonicalizer> = {
  "mcp-server": canonicalizeMcpServer,
  skill: canonicalizeSkill,
  instructions: canonicalizeInstructions,
  permissions: canonicalizeGeneric,
  plugin: canonicalizePlugin,
  env: canonicalizeGeneric,
  "architectural-constraints": canonicalizeGeneric,
  policy: canonicalizeGeneric,
  extends: canonicalizeGeneric,
  "native-extension": canonicalizeGeneric,
  hook: canonicalizeHook,
  subagent: canonicalizeSubagent,
};

// ── public API ──────────────────────────────────────────────────

/**
 * The row name for an instructions file. Every surface keeps its instructions
 * in a differently named file (CLAUDE.md, AGENTS.md, copilot-instructions.md),
 * so a file-based identity put one surface's copy in a row the source never
 * shared: a copy the app reported as done left the gap open (AC-57). Identity
 * is the scope instead; the file stays in `provenance`.
 */
export function instructionsRowName(scope: SurfaceScope): string {
  return scope === "user" ? "User instructions" : "Project instructions";
}

/** Normalize one observed resource into its canonical, digested form. */
export function normalizeResource(resource: ObservedResource): NormalizedResource {
  const canonicalForm = CANONICALIZERS[resource.kind](resource.value);
  const name =
    resource.kind === "instructions" ?instructionsRowName(resource.scope) : resource.name;
  return {
    surface: resource.surface,
    kind: resource.kind,
    name,
    identityKey: `${resource.kind}:${name.toLowerCase().trim()}`,
    scope: resource.scope,
    canonicalForm,
    digest: digestValue(canonicalForm),
    provenance: { ...resource.provenance },
    ...(resource.needsConfirmation ? { needsConfirmation: true as const } : {}),
    ...(resource.linked ? { linked: true as const } : {}),
    ...(resource.off ? { off: true as const } : {}),
  };
}

/** Normalize every resource of one surface observation, order preserved. */
export function normalizeObservation(obs: SurfaceObservation): NormalizedResource[] {
  return obs.resources.map(normalizeResource);
}
