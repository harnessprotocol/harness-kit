import { PRODUCT_FAMILIES, SURFACE_IDS, resolveFamilyAlias, resolveRenamedSurfaceId } from "../surfaces/types.js";
import type {
  ConfigStore,
  DetectProbe,
  MarketplaceFormatId,
  MarketplaceStore,
  PluginInstallModel,
  PlatformPathOverrides,
  StoreFormatId,
  SurfaceDescriptor,
  SurfaceScope,
} from "../surfaces/types.js";
import type { PluginSelector } from "../plugins/installer.js";
import { HARNESS_RESOURCE_KINDS } from "../portability/types.js";
import type { HarnessResourceKind } from "../portability/types.js";
import { isRecord } from "../utils/is-record.js";
import { dialectFromShape } from "../surfaces/mcp-dialects.js";
import type { McpDialect, McpTransport } from "../surfaces/mcp-dialects.js";

/**
 * Definitions bundle format v1 (design.md §7, D7 / ADR 0004).
 *
 * The bundle is the serialized form of the surface definitions and capability
 * matrix that CI compiles and publishes to `harnesskit.ai/definitions/v1/`.
 * This module is the FORMAT only — pure construction (`toBundle`) and
 * structural validation (`fromBundle`) of the JSON payload. In M1 the bundle
 * is loaded from disk or memory.
 *
 * Deliberately NOT here — remote fetch, detached-signature verification and
 * `bundleNumber` anti-rollback all live in `feed.ts` (M4). Key ROTATION is
 * not built anywhere yet: see the trust-anchor note in `feed.ts` for why
 * cross-signed transition statements were withdrawn rather than shipped.
 *
 * Open M4 design question: runtime-extensible surface ids. Today `fromBundle`
 * rejects any surface id outside the compiled `SURFACE_IDS` union, so a
 * remote bundle can update known surfaces but cannot introduce new ones
 * without an app release. Whether (and how) a bundle may carry surfaces
 * unknown to the binary is decided in M4.
 *
 * Validation is hand-rolled: core avoids runtime schema compilers because the
 * desktop webview's CSP forbids eval'd validators. Validators CONSTRUCT their
 * output field-by-field (tolerant reader: unknown keys are dropped), so a
 * future required field on the descriptor types is a compile error here.
 */

export const BUNDLE_FORMAT_VERSION = 1 as const;

/**
 * Error thrown by `toBundle`/`fromBundle`. The stable `code` lets M4's
 * fallback path distinguish "this binary is too old for the bundle"
 * (`unsupported-version` → fall back to the embedded snapshot, suggest an
 * update) from a corrupt/truncated payload (`malformed`).
 */
export class BundleError extends Error {
  readonly code: "unsupported-version" | "malformed";

  constructor(code: "unsupported-version" | "malformed", message: string) {
    super(message);
    this.name = "BundleError";
    this.code = code;
  }
}

export interface DefinitionsBundle {
  formatVersion: typeof BUNDLE_FORMAT_VERSION;
  /** Monotonic publish counter; anti-rollback enforcement arrives with signing (M4). */
  bundleNumber: number;
  /** ISO-8601 timestamp of bundle generation. */
  generatedAt: string;
  /** Surface descriptors carried by this bundle (may be a subset of SURFACE_IDS). */
  surfaces: SurfaceDescriptor[];
  /** Capability matrix payload (TargetResourceCapability[] in practice); carried opaquely in v1. */
  capabilityMatrix: unknown;
}

/** Build a v1 bundle object. `generatedAt` defaults to the current time. */
export function toBundle(input: {
  surfaces: SurfaceDescriptor[];
  capabilityMatrix: unknown;
  bundleNumber: number;
  generatedAt?: string;
}): DefinitionsBundle {
  if (!Number.isInteger(input.bundleNumber) || input.bundleNumber < 0) {
    fail(`bundleNumber must be a non-negative integer (got ${describe(input.bundleNumber)})`);
  }
  return {
    formatVersion: BUNDLE_FORMAT_VERSION,
    bundleNumber: input.bundleNumber,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    surfaces: input.surfaces,
    capabilityMatrix: input.capabilityMatrix,
  };
}

function fail(message: string, code: "unsupported-version" | "malformed" = "malformed"): never {
  throw new BundleError(code, `Invalid definitions bundle: ${message}`);
}

function isOneOf<T extends string>(value: string, options: readonly T[]): value is T {
  return (options as readonly string[]).includes(value);
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    fail(`${path} must be a string (got ${describe(value)})`);
  }
  return value;
}

function requireKind(value: unknown, path: string): HarnessResourceKind {
  const kind = requireString(value, path);
  if (!isOneOf(kind, HARNESS_RESOURCE_KINDS)) {
    fail(
      `${path} "${kind}" is not a known resource kind. ` +
        `Known kinds: ${HARNESS_RESOURCE_KINDS.join(", ")}`,
    );
  }
  return kind;
}

function requireScope(value: unknown, path: string): SurfaceScope {
  if (value !== "user" && value !== "project") {
    fail(`${path} must be "user" or "project" (got ${describe(value)})`);
  }
  return value;
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object";
  if (typeof value === "number") return `number ${String(value)}`;
  return `${typeof value} ${JSON.stringify(value)}`;
}

function validatePathOverrides(
  value: unknown,
  path: string,
): PlatformPathOverrides | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    fail(`${path} must be an object of per-OS path strings (got ${describe(value)})`);
  }
  const overrides: PlatformPathOverrides = {};
  for (const os of ["darwin", "win32", "linux"] as const) {
    if (value[os] !== undefined) {
      overrides[os] = requireString(value[os], `${path}.${os}`);
    }
  }
  return overrides;
}

function validateProbe(value: unknown, path: string): DetectProbe {
  if (!isRecord(value)) {
    fail(`${path} must be an object (got ${describe(value)})`);
  }
  const probe: DetectProbe = {
    scope: requireScope(value.scope, `${path}.scope`),
    path: requireString(value.path, `${path}.path`),
  };
  const pathByPlatform = validatePathOverrides(value.pathByPlatform, `${path}.pathByPlatform`);
  if (pathByPlatform !== undefined) probe.pathByPlatform = pathByPlatform;
  return probe;
}

const SUBAGENT_SHAPES = ["frontmatter", "frontmatter-or-file", "path", "path-dashes", "toml"] as const;

function validateStore(value: unknown, path: string): ConfigStore {
  if (!isRecord(value)) {
    fail(`${path} must be an object (got ${describe(value)})`);
  }
  // `formatId` is deliberately open-set (any string) per design §3: a
  // descriptor referencing a format this binary lacks renders the surface as
  // "needs app update" — degraded, never crashed. So an unknown value must
  // survive validation for downstream code to degrade on. `kind` is the
  // opposite: it keys the capability matrix, so it is validated against the
  // closed HARNESS_RESOURCE_KINDS set.
  const store: ConfigStore = {
    kind: requireKind(value.kind, `${path}.kind`),
    scope: requireScope(value.scope, `${path}.scope`),
    formatId: requireString(value.formatId, `${path}.formatId`) as StoreFormatId,
    path: requireString(value.path, `${path}.path`),
  };
  const pathByPlatform = validatePathOverrides(value.pathByPlatform, `${path}.pathByPlatform`);
  if (pathByPlatform !== undefined) store.pathByPlatform = pathByPlatform;
  if (value.shape !== undefined) {
    if (!isRecord(value.shape)) {
      fail(`${path}.shape must be an object (got ${describe(value.shape)})`);
    }
    const shape: NonNullable<ConfigStore["shape"]> = {};
    if (value.shape.rootKey !== undefined) {
      shape.rootKey = requireString(value.shape.rootKey, `${path}.shape.rootKey`);
    }
    if (value.shape.envRefDialect !== undefined) {
      if (value.shape.envRefDialect !== "plain" && value.shape.envRefDialect !== "vscode") {
        fail(`${path}.shape.envRefDialect must be "plain" or "vscode" (got ${describe(value.shape.envRefDialect)})`);
      }
      shape.envRefDialect = value.shape.envRefDialect;
    }
    if (value.shape.directory !== undefined) {
      if (value.shape.directory !== true) {
        fail(`${path}.shape.directory must be true when present (got ${describe(value.shape.directory)})`);
      }
      shape.directory = true;
    }
    if (value.shape.subagents !== undefined) {
      const naming = requireString(value.shape.subagents, `${path}.shape.subagents`);
      if (!isOneOf(naming, SUBAGENT_SHAPES)) {
        fail(`${path}.shape.subagents must be one of ${SUBAGENT_SHAPES.join(", ")} (got ${describe(naming)})`);
      }
      shape.subagents = naming;
    }
    store.shape = shape;
  }
  if (value.mcp !== undefined) {
    store.mcp = validateMcpDialect(value.mcp, `${path}.mcp`);
  } else if (store.formatId === "mcp-config" && store.shape) {
    // A bundle that still describes the entry shape the old way.
    store.mcp = dialectFromShape(store.shape);
  }
  if (value.enablement !== undefined) {
    if (!Array.isArray(value.enablement)) {
      fail(`${path}.enablement must be an array (got ${describe(value.enablement)})`);
    }
    store.enablement = value.enablement.map((source, i) => {
      const at = `${path}.enablement[${i}]`;
      if (!isRecord(source)) fail(`${at} must be an object (got ${describe(source)})`);
      return {
        scope: requireScope(source.scope, `${at}.scope`),
        path: requireString(source.path, `${at}.path`),
      };
    });
  }
  if (value.needsConfirmation !== undefined) {
    if (typeof value.needsConfirmation !== "boolean") {
      fail(`${path}.needsConfirmation must be a boolean (got ${describe(value.needsConfirmation)})`);
    }
    store.needsConfirmation = value.needsConfirmation;
  }
  if (value.syntax !== undefined) {
    const syntax = requireString(value.syntax, `${path}.syntax`);
    if (syntax !== "json" && syntax !== "jsonc" && syntax !== "toml" && syntax !== "yaml") {
      fail(`${path}.syntax must be "json", "jsonc", "toml" or "yaml" (got ${JSON.stringify(syntax)})`);
    }
    store.syntax = syntax;
  }
  if (value.platforms !== undefined) {
    store.platforms = validateStringArray(value.platforms, `${path}.platforms`).map((p, i) =>
      requireOneOf(p, ["darwin", "win32", "linux"] as const, `${path}.platforms[${i}]`),
    );
  }
  if (value.siblingPaths !== undefined) {
    store.siblingPaths = validateStringArray(value.siblingPaths, `${path}.siblingPaths`);
  }
  if (value.writable !== undefined) {
    if (value.writable !== false) {
      fail(`${path}.writable must be false when present (got ${describe(value.writable)})`);
    }
    store.writable = false;
  }
  if (value.trustGated !== undefined) {
    if (value.trustGated !== true) {
      fail(`${path}.trustGated must be true when present (got ${describe(value.trustGated)})`);
    }
    store.trustGated = true;
  }
  if (value.deprecatedAfter !== undefined) {
    const month = requireString(value.deprecatedAfter, `${path}.deprecatedAfter`);
    if (!/^\d{4}-\d{2}$/.test(month)) {
      fail(`${path}.deprecatedAfter must be YYYY-MM (got ${JSON.stringify(month)})`);
    }
    store.deprecatedAfter = month;
  }
  if (value.writeWhen !== undefined) {
    const at = `${path}.writeWhen`;
    if (!isRecord(value.writeWhen)) fail(`${at} must be an object (got ${describe(value.writeWhen)})`);
    const writeWhenPaths = validatePathOverrides(value.writeWhen.pathByPlatform, `${at}.pathByPlatform`);
    store.writeWhen = {
      file: requireString(value.writeWhen.file, `${at}.file`),
      ...(writeWhenPaths !== undefined ? { pathByPlatform: writeWhenPaths } : {}),
      scope: requireScope(value.writeWhen.scope, `${at}.scope`),
      jsonPath: validateStringArray(value.writeWhen.jsonPath, `${at}.jsonPath`),
      equals: value.writeWhen.equals,
    };
  }
  return store;
}

const MCP_TRANSPORTS: readonly McpTransport[] = ["stdio", "http", "sse", "ws"];
const MCP_ENV_REFS = ["plain", "vscode", "opencode", "none"] as const;

function requireOneOf<T extends string>(value: unknown, options: readonly T[], path: string): T {
  if (typeof value !== "string" || !isOneOf(value, options)) {
    fail(`${path} must be one of ${options.map((o) => JSON.stringify(o)).join(", ")} (got ${describe(value)})`);
  }
  return value;
}

/** Field-by-field `McpDialect` validation; unknown keys are dropped. */
function validateMcpDialect(value: unknown, path: string): McpDialect {
  if (!isRecord(value)) fail(`${path} must be an object (got ${describe(value)})`);
  const root = validateStringArray(value.root, `${path}.root`);
  if (root.length === 0) fail(`${path}.root must not be empty`);

  const t = value.transport;
  if (!isRecord(t)) fail(`${path}.transport must be an object (got ${describe(t)})`);
  const field = t.field === null ? null : requireOneOf(t.field, ["type", "transport"] as const, `${path}.transport.field`);
  if (!isRecord(t.values)) fail(`${path}.transport.values must be an object (got ${describe(t.values)})`);
  const values: McpDialect["transport"]["values"] = {};
  for (const [key, spelled] of Object.entries(t.values)) {
    const transport = requireOneOf(key, MCP_TRANSPORTS, `${path}.transport.values key`);
    values[transport] = requireString(spelled, `${path}.transport.values.${key}`);
  }
  const transport: McpDialect["transport"] = { field, values };
  if (t.omitForStdio !== undefined) {
    if (typeof t.omitForStdio !== "boolean") {
      fail(`${path}.transport.omitForStdio must be a boolean (got ${describe(t.omitForStdio)})`);
    }
    transport.omitForStdio = t.omitForStdio;
  }

  const supports = validateStringArray(value.supports, `${path}.supports`).map((s, i) =>
    requireOneOf(s, MCP_TRANSPORTS, `${path}.supports[${i}]`),
  );

  const dialect: McpDialect = {
    root,
    transport,
    urlField: requireOneOf(value.urlField, ["url", "serverUrl", "httpUrl", "uri"] as const, `${path}.urlField`),
    command: requireOneOf(value.command, ["string+args", "array"] as const, `${path}.command`),
    envField: requireOneOf(value.envField, ["env", "environment", "envs"] as const, `${path}.envField`),
    envRef: requireOneOf(value.envRef, MCP_ENV_REFS, `${path}.envRef`),
    supports,
  };
  if (value.sseUrlField !== undefined) dialect.sseUrlField = requireString(value.sseUrlField, `${path}.sseUrlField`);
  if (value.altUrlFields !== undefined) dialect.altUrlFields = validateStringArray(value.altUrlFields, `${path}.altUrlFields`);
  if (value.commandField !== undefined) {
    dialect.commandField = requireOneOf(value.commandField, ["command", "cmd"] as const, `${path}.commandField`);
  }
  if (value.disabled !== undefined) {
    const at = `${path}.disabled`;
    if (!isRecord(value.disabled)) fail(`${at} must be an object (got ${describe(value.disabled)})`);
    if (typeof value.disabled.invert !== "boolean") {
      fail(`${at}.invert must be a boolean (got ${describe(value.disabled.invert)})`);
    }
    dialect.disabled = {
      field: requireOneOf(value.disabled.field, ["disabled", "enabled"] as const, `${at}.field`),
      invert: value.disabled.invert,
    };
  }
  if (value.extraFields !== undefined) {
    if (!isRecord(value.extraFields)) fail(`${path}.extraFields must be an object (got ${describe(value.extraFields)})`);
    dialect.extraFields = { ...value.extraFields };
  }
  if (value.nonServerTypes !== undefined) {
    dialect.nonServerTypes = validateStringArray(value.nonServerTypes, `${path}.nonServerTypes`);
  }
  if (value.nameField !== undefined) {
    dialect.nameField = requireOneOf(value.nameField, ["name"] as const, `${path}.nameField`);
  }
  return dialect;
}

function validateMarketplaceStore(value: unknown, path: string): MarketplaceStore {
  if (!isRecord(value)) {
    fail(`${path} must be an object (got ${describe(value)})`);
  }
  // `formatId` is open-set for the same reason store formatIds are: a bundle
  // naming a marketplace format this binary lacks must survive validation so
  // the reader can degrade rather than reject the whole bundle.
  const store: MarketplaceStore = {
    scope: requireScope(value.scope, `${path}.scope`),
    formatId: requireString(value.formatId, `${path}.formatId`) as MarketplaceFormatId,
    path: requireString(value.path, `${path}.path`),
  };
  const pathByPlatform = validatePathOverrides(value.pathByPlatform, `${path}.pathByPlatform`);
  if (pathByPlatform !== undefined) store.pathByPlatform = pathByPlatform;
  return store;
}

function validateStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) fail(`${path} must be an array (got ${describe(value)})`);
  return value.map((item, i) => requireString(item, `${path}[${i}]`));
}

/**
 * The fixed argv that precedes the selector. These are subcommand verbs
 * (`plugin`, `install`); an entry starting with `-` would be an option a
 * bundle author chose for us, which is how `["-c", "…"]` becomes a shell.
 */
function validateVerbArgs(value: unknown, path: string): string[] {
  const args = validateStringArray(value, path);
  args.forEach((argument, index) => {
    if (argument.startsWith("-") || argument.length === 0) {
      fail(
        `${path}[${index}] must be a subcommand verb, not an option (got ${JSON.stringify(argument)})`,
      );
    }
  });
  return args;
}

function validateSelector(value: unknown, path: string): PluginSelector {
  const raw = requireString(value, path);
  if (raw !== "identity" && raw !== "name") {
    fail(`${path} must be "identity" or "name" (got ${JSON.stringify(raw)})`);
  }
  return raw;
}

function validatePluginInstall(value: unknown, path: string): PluginInstallModel {
  if (!isRecord(value)) fail(`${path} must be an object (got ${describe(value)})`);
  if (value.kind === "unpack") return { kind: "unpack" };
  if (value.kind !== "native") {
    fail(`${path}.kind must be "native" or "unpack" (got ${describe(value.kind)})`);
  }
  // A bundle is fetched from a remote feed (M4) and every field below reaches
  // argv. Type-checking them as strings is not enough: `binary: "/bin/sh"`
  // with `installArgs: ["-c", "…"]` is a valid shape and arbitrary execution.
  // The binary must be a bare command name resolved on PATH, and the fixed
  // verb args must be verbs, not options.
  const binary = requireString(value.binary, `${path}.binary`);
  if (/[\\/]/.test(binary) || binary.startsWith("-") || binary.length === 0) {
    fail(
      `${path}.binary must be a bare executable name, not a path or an option (got ${JSON.stringify(binary)})`,
    );
  }
  const model: PluginInstallModel = {
    kind: "native",
    binary,
    installArgs: validateVerbArgs(value.installArgs, `${path}.installArgs`),
    uninstallArgs: validateVerbArgs(value.uninstallArgs, `${path}.uninstallArgs`),
    installSelector: validateSelector(value.installSelector, `${path}.installSelector`),
    uninstallSelector: validateSelector(value.uninstallSelector, `${path}.uninstallSelector`),
  };
  if (value.scope !== undefined) {
    if (!isRecord(value.scope)) fail(`${path}.scope must be an object (got ${describe(value.scope)})`);
    if (!isRecord(value.scope.values)) {
      fail(`${path}.scope.values must be an object (got ${describe(value.scope.values)})`);
    }
    const values: Record<SurfaceScope, string | null> = { user: null, project: null };
    for (const scope of ["user", "project"] as const) {
      const raw = value.scope.values[scope];
      if (raw === undefined || raw === null) continue;
      values[scope] = requireString(raw, `${path}.scope.values.${scope}`);
    }
    model.scope = { flag: requireString(value.scope.flag, `${path}.scope.flag`), values };
    if (value.scope.nativeValues !== undefined) {
      model.scope.nativeValues = validateStringArray(
        value.scope.nativeValues,
        `${path}.scope.nativeValues`,
      );
    }
  }
  if (value.jsonFlag !== undefined) {
    model.jsonFlag = requireString(value.jsonFlag, `${path}.jsonFlag`);
  }
  return model;
}

function validateSurface(value: unknown, path: string): SurfaceDescriptor {
  if (!isRecord(value)) {
    fail(`${path} must be an object (got ${describe(value)})`);
  }
  const id = resolveRenamedSurfaceId(requireString(value.id, `${path}.id`));
  if (!isOneOf(id, SURFACE_IDS)) {
    fail(
      `${path}.id "${id}" is not a known surface id. Known ids: ${SURFACE_IDS.join(", ")}. ` +
        `(Surfaces beyond this build's compiled set are not supported until M4.)`,
    );
  }
  const family = resolveFamilyAlias(requireString(value.family, `${path}.family`));
  if (!isOneOf(family, PRODUCT_FAMILIES)) {
    fail(
      `${path}.family "${family}" is not a known product family. ` +
        `Known families: ${PRODUCT_FAMILIES.join(", ")}`,
    );
  }
  if (typeof value.priority !== "boolean") {
    fail(`${path}.priority must be a boolean (got ${describe(value.priority)})`);
  }
  if (!Array.isArray(value.detect)) {
    fail(`${path}.detect must be an array (got ${describe(value.detect)})`);
  }
  if (!Array.isArray(value.stores)) {
    fail(`${path}.stores must be an array (got ${describe(value.stores)})`);
  }
  if (!Array.isArray(value.notApplicable)) {
    fail(`${path}.notApplicable must be an array (got ${describe(value.notApplicable)})`);
  }
  const verifiedAt = requireString(value.verifiedAt, `${path}.verifiedAt`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedAt)) {
    fail(`${path}.verifiedAt must be an ISO date YYYY-MM-DD (got ${JSON.stringify(verifiedAt)})`);
  }
  const docs = validateStringArray(value.docs, `${path}.docs`);
  if (docs.length === 0) fail(`${path}.docs must list at least one URL`);
  const surface: SurfaceDescriptor = {
    id,
    label: requireString(value.label, `${path}.label`),
    verifiedAt,
    docs,
    family,
    priority: value.priority,
    detect: value.detect.map((probe, i) => validateProbe(probe, `${path}.detect[${i}]`)),
    stores: value.stores.map((store, i) => validateStore(store, `${path}.stores[${i}]`)),
    // Closed-set like store kinds — see the note in validateStore.
    notApplicable: value.notApplicable.map(
      (kind, i) => requireKind(kind, `${path}.notApplicable[${i}]`),
    ),
  };
  if (value.requiredBinary !== undefined) {
    surface.requiredBinary = Array.isArray(value.requiredBinary)
      ? validateStringArray(value.requiredBinary, `${path}.requiredBinary`)
      : requireString(value.requiredBinary, `${path}.requiredBinary`);
  }
  if (value.aliases !== undefined) {
    surface.aliases = validateStringArray(value.aliases, `${path}.aliases`);
  }
  if (value.appBundles !== undefined) {
    surface.appBundles = validateStringArray(value.appBundles, `${path}.appBundles`);
  }
  if (value.ambiguousDetect !== undefined) {
    surface.ambiguousDetect = validateStringArray(value.ambiguousDetect, `${path}.ambiguousDetect`);
  }
  if (value.skillsLayout !== undefined) {
    if (value.skillsLayout !== "nested") {
      fail(`${path}.skillsLayout must be "nested" when present (got ${describe(value.skillsLayout)})`);
    }
    surface.skillsLayout = "nested";
  }
  if (value.skillsReadDirect !== undefined) {
    if (value.skillsReadDirect !== true) {
      fail(`${path}.skillsReadDirect must be true when present (got ${describe(value.skillsReadDirect)})`);
    }
    surface.skillsReadDirect = true;
  }
  if (value.compileInstructionFile !== undefined) {
    surface.compileInstructionFile = requireString(value.compileInstructionFile, `${path}.compileInstructionFile`);
  }
  if (value.compileLabel !== undefined) {
    surface.compileLabel = requireString(value.compileLabel, `${path}.compileLabel`);
  }
  if (value.compileRequiredBinary !== undefined) {
    surface.compileRequiredBinary = requireString(value.compileRequiredBinary, `${path}.compileRequiredBinary`);
  }
  if (value.compileSkillsDir !== undefined) {
    surface.compileSkillsDir =
      value.compileSkillsDir === null ? null : requireString(value.compileSkillsDir, `${path}.compileSkillsDir`);
  }
  if (value.compileGlobalSkillsDir !== undefined) {
    surface.compileGlobalSkillsDir = requireString(value.compileGlobalSkillsDir, `${path}.compileGlobalSkillsDir`);
  }
  if (value.pluginInstall !== undefined) {
    surface.pluginInstall = validatePluginInstall(value.pluginInstall, `${path}.pluginInstall`);
  }
  if (value.marketplaces !== undefined) {
    if (!Array.isArray(value.marketplaces)) {
      fail(`${path}.marketplaces must be an array (got ${describe(value.marketplaces)})`);
    }
    surface.marketplaces = value.marketplaces.map((store, i) =>
      validateMarketplaceStore(store, `${path}.marketplaces[${i}]`),
    );
  }
  if (value.mergedClients !== undefined) {
    if (!Array.isArray(value.mergedClients)) {
      fail(`${path}.mergedClients must be an array (got ${describe(value.mergedClients)})`);
    }
    surface.mergedClients = value.mergedClients.map((client, i) =>
      requireString(client, `${path}.mergedClients[${i}]`),
    );
  }
  return surface;
}

/**
 * Validate a parsed JSON value as a v1 definitions bundle.
 *
 * Structural checks only — no signature verification and no bundleNumber
 * monotonicity (both M4). Throws a `BundleError` with an actionable message
 * on the first problem found; `code` is "unsupported-version" for a
 * formatVersion mismatch and "malformed" for everything else. Unknown keys
 * on any object are dropped (tolerant reader).
 */
export function fromBundle(value: unknown): DefinitionsBundle {
  if (!isRecord(value)) {
    fail(`expected an object (got ${describe(value)})`);
  }
  if (value.formatVersion !== BUNDLE_FORMAT_VERSION) {
    fail(
      `unsupported formatVersion ${JSON.stringify(value.formatVersion)}; ` +
        `this build supports formatVersion ${BUNDLE_FORMAT_VERSION}. ` +
        `Update harness-kit to read newer bundles.`,
      "unsupported-version",
    );
  }
  const { bundleNumber } = value;
  if (typeof bundleNumber !== "number" || !Number.isInteger(bundleNumber) || bundleNumber < 0) {
    fail(`bundleNumber must be a non-negative integer (got ${describe(bundleNumber)})`);
  }
  const generatedAt = requireString(value.generatedAt, "generatedAt");
  if (Number.isNaN(Date.parse(generatedAt))) {
    fail(`generatedAt must be an ISO-8601 timestamp (got ${JSON.stringify(generatedAt)})`);
  }
  if (!("capabilityMatrix" in value)) {
    fail(`missing capabilityMatrix (carried opaquely, but the key must be present)`);
  }
  if (!Array.isArray(value.surfaces)) {
    fail(`surfaces must be an array (got ${describe(value.surfaces)})`);
  }
  return {
    formatVersion: BUNDLE_FORMAT_VERSION,
    bundleNumber,
    generatedAt,
    surfaces: value.surfaces.map((surface, i) => validateSurface(surface, `surfaces[${i}]`)),
    capabilityMatrix: value.capabilityMatrix,
  };
}
