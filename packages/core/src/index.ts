// Types
export type {
  CompileOptions,
  CompileReport,
  CompileReportEntry,
  CompileResult,
  DetectedPlatform,
  EnvDeclaration,
  FileAction,
  FileActionType,
  ArchitecturalCheck,
  ArchitecturalConstraints,
  ArchitecturalLinter,
  ArchitecturalReviewPattern,
  ArchitecturalReviewPolicy,
  ArchitecturalStructuralTest,
  HarnessConfig,
  HarnessInstructions,
  HarnessMetadata,
  HarnessPermissions,
  HarnessPlugin,
  HarnessPolicy,
  HarnessSkillRef,
  HarnessVendorConfig,
  PolicySourceConstraint,
  McpServer,
  McpServerNetwork,
  McpServerStdio,
  OrphanedBlock,
  ValidationError,
  ValidationResult,
} from "./types.js";

export type { FsProvider } from "./fs-provider.js";
export type { ParseResult } from "./parser/parse-harness.js";

// Security scanner types
export type { ScanOptions, ScanDirectoryOptions } from "./security/scanner.js";
export type { ScanContext, RuleResult, SecurityRule } from "./security/rules.js";
export type {
  FormattedSecurityReport,
  ReportSection,
  FormattedFinding,
  PermissionsSection,
  PermissionItem,
} from "./security/report.js";

// Parser
export { parseHarness } from "./parser/parse-harness.js";

// Validation
export { validateHarness, validateHarnessYaml, validateSkillName } from "./schema/validate.js";

// Platform detection
export { detectPlatforms } from "./detect/detect-platforms.js";

// Target metadata
export type { IntegrationTarget } from "./adapters/target-metadata.js";
export { TARGETS, getTarget, AGENTS_MD_TARGETS } from "./adapters/target-metadata.js";

// Compile
export { compile, computeSourceFingerprint } from "./compile/compile.js";
export { compileInstructions, getAllInstructionFilePaths, getSlotMappings } from "./compile/instructions.js";
export { renderArchitecturalConstraints } from "./compile/architectural-constraints.js";
export { compileMcpServers } from "./compile/mcp-servers.js";
export {
  toDialect as toEnvRefDialect,
  fromDialect as fromEnvRefDialect,
  type EnvRefDialect,
} from "./compile/env-refs.js";
export type { McpDialect, McpTransport } from "./surfaces/mcp-dialects.js";
export {
  CLAUDE_DIALECT,
  COPILOT_CLI_DIALECT,
  COPILOT_PORTABLE_DIALECT,
  VSCODE_SERVERS_DIALECT,
  UnsupportedTransportError,
  dialectFromShape,
  fromDialect,
  isEntryDisabled,
  toDialect,
} from "./surfaces/mcp-dialects.js";
export { compileSkills } from "./compile/skills.js";
export { checkRetiredSettings } from "./compile/check-native.js";
export { compilePermissions, buildPermissionsText } from "./compile/permissions.js";
export { resolveExtends } from "./compile/extends.js";

// Discovery (manifest-first skill resolution utilities)
export { findSkillFiles, computeSourceDir } from "./compile/discovery.js";

// Lockfile
export type { LockedPlugin, LockedResource, LockFile } from "./compile/lockfile.js";
export {
  readLockFile,
  writeLockFile,
  isLockFileFresh,
  getMissingLockEntries,
} from "./compile/lockfile.js";

// Check (drift detection)
export type { CheckEntry, CheckResult } from "./compile/check.js";
export {
  computeFileHash,
  extractMarkerContent,
  instructionDrift,
  directorySignature,
  directoriesEqual,
  checkCompiled,
  getCheckableTargets,
} from "./compile/check.js";

// Markers
export {
  buildMarkerBlock,
  findMarkerBlock,
  replaceMarkerBlock,
  appendMarkerBlock,
  findOrphanedMarkerBlocks,
  removeOrphanedBlocks,
} from "./compile/markers.js";

// Report
export { buildReport } from "./report/report.js";

// Utilities
export { posixJoin, posixDirname } from "./utils/posix-path.js";
export type {
  NativeExtensionBlock,
  NativeExtensionFile,
  NativeExtensionSetting,
} from "./portability/native-extensions.js";
export {
  captureNativeExtensions,
  parseNativeExtensionBlock,
} from "./portability/native-extensions.js";
export {
  PERSONAL_PROFILE_PATH,
  LEGACY_PERSONAL_PROFILE_PATH,
  LEGACY_PERSONAL_PROFILE_WARNING,
} from "./portability/profile-path.js";
export { scanPortableContent } from "./portability/capsule.js";
export { scanHarnessArtifact } from "./portability/artifact-security.js";
export { isLegacyFormat, isProtocolV2 } from "./utils/legacy.js";
export { CURRENT_PROTOCOL_VERSION } from "./utils/protocol-version.js";

// Security scanner
export { scanPlugin, scanDirectory } from "./security/scanner.js";
export { scanLabel } from "./security/label.js";
export { MEASURED_RULES } from "./security/standards.js";
export {
  runSecurityRules,
  detectExternalUrls,
  detectEnvVarExfiltration,
  detectBroadFilesystemAccess,
  detectSuspiciousScripts,
  detectNetworkAccess,
  detectAgentInstructions,
  ALL_RULES,
} from "./security/rules.js";
export { formatSecurityReport } from "./security/report.js";
export { findingName } from "./security/finding-name.js";
export type {
  InstalledItem,
  InstalledItemSource,
  InstalledFile,
  InstalledFolder,
  ScannedKind,
} from "./security/installed.js";
export {
  InstalledFolderFs,
  installedContentRoots,
  installedItems,
  asSwitchedOn,
  scanInstalledFolder,
  scanInstalledServer,
} from "./security/installed.js";

// ── Adapters (WP-2.1 + WP-2.2) ─────────────────────────────────
//
// The bidirectional adapter abstraction. `exportConfig` bodies are real and
// refactored from the pre-existing compile pipeline (byte-identical output).
// `importConfig` bodies are now real too (WP-2.2) for all four registered
// adapters — see each adapter's index.ts and ../import/. `diff` remains
// typed but unimplemented — lands in a future WP.
export type {
  AdapterId,
  HarnessDomain,
  FeatureSupport,
  AdapterCapabilities,
  AdapterContext,
  HarnessAdapter,
  FilePlan,
  DetectResult,
  ImportedFragment,
} from "./adapters/adapter.js";
export { domainSkippedWarning } from "./adapters/adapter.js";
export { domainHasContent } from "./adapters/domain-content.js";
export {
  ADAPTERS,
  getAdapter,
  getAllAdapters,
  adapterIdForTarget,
  groupSurfacesByAdapter,
} from "./adapters/registry.js";
export { claudeCodeAdapter } from "./adapters/claude-code/index.js";
export { cursorAdapter } from "./adapters/cursor/index.js";
export { copilotAdapter } from "./adapters/copilot/index.js";
export { agentsMdAdapter } from "./adapters/agents-md/index.js";
export { opencodeAdapter } from "./adapters/opencode/index.js";
export { piAdapter } from "./adapters/pi/index.js";

// ── Import (WP-2.2): reverse-import engine ────────────────────
//
// Scans a machine's existing native tool configs and synthesizes one
// schema-valid harness.yaml. Node-agnostic — only touches disk through the
// supplied FsProvider.
export type {
  ImportSource,
  Provenance,
  OpaqueInstructionBlock,
  ImportedInstructions,
  ImportedMcpServers,
  ImportedPermissions,
  ImportedSkillRef,
  ImportedSkills,
  AdapterImportResult,
  AdapterFindingsSummary,
  ImportFindings,
  ImportConflict,
  ImportProvenanceMap,
  ImportProjectResult,
} from "./import/types.js";
export type { ImportContext } from "./import/import-project.js";
export type { SynthesizeResult } from "./import/synthesize.js";
export { importProject, importMachine, importProjectValidated } from "./import/import-project.js";
export { importFromInventory, withInventorySections } from "./import/import-inventory.js";
export type { InventoryImportMeta, InventoryImportResult } from "./import/import-inventory.js";
export {
  fileDigest,
  legacySkillDirectoryDigest,
  matchesSkillDirectoryDigest,
  skillDirectoryDigest,
} from "./import/read-skills.js";
export { synthesize } from "./import/synthesize.js";
export {
  stripHarnessMarkerBlocks,
  isEntirelyMarkerGenerated,
  readInstructionFileAsOpaqueBlock,
} from "./import/read-instructions.js";
export { readMcpConfigFile } from "./import/read-mcp.js";
export { readClaudeSettingsPermissions } from "./import/read-permissions.js";

// ── Observe (Task 7): read-side store executors + codecs ──────
//
// Given a Surface-registry ConfigStore and a resolved absolute path, read
// the store's raw contents into a normalized intermediate shape. Absence is
// "not configured" (empty result), malformed content and unknown formatIds
// degrade to skipped[] diagnostics — never a throw. Per-surface observation
// (Task 8) and normalization/digests (Task 9) build on this.
export type {
  StoreEntry,
  SkippedEntry,
  StoreReadResult,
  StoreReadContext,
  SkillStoreValue,
  InstructionsStoreValue,
  MarketplaceEntry,
  MarketplaceReadResult,
} from "./observe/read-store.js";
export { readStore, readMarketplaceStore, relativizeHome } from "./observe/read-store.js";

// ── Process execution (design.md §4, D3) ─────────────────────
//
// The second injected effect beside FsProvider. Core never imports
// node:child_process; NodeProcessRunner is exported from the `node` entry
// only, so the webview bundle cannot pull it in. `assertSafeArgs` guards the
// values that reach argv — plugin identities come from files other tools
// write, and a name beginning `-` would be read as an option.
export type {
  ProcessRunner,
  ProcessCommand,
  ProcessResult,
} from "./process-runner.js";
export { assertSafeArgs, isFlagLike, UnsafeArgumentError } from "./process-runner.js";

// ── PluginBroker (AC-18/19/20) ───────────────────────────────
//
// Native drivers shell out to each surface's own installer through
// ProcessRunner; the unpack driver places a plugin's skills into surfaces
// with no plugin model. Planning is pure and separate from execution so the
// exact invocation can be displayed (AC-28) and --dry-run is the same path.
export type {
  NativePluginInstaller,
  PluginActionPlan,
  PluginActionRequest,
  PluginSelector,
} from "./plugins/installer.js";
export { planNativePluginAction } from "./plugins/installer.js";
export type { UnpackPlan } from "./plugins/unpack.js";
export { planUnpackAction, catalogSkillContent } from "./plugins/unpack.js";
export type CatalogSkillFile = { dir: string; content: string };
export type {
  BrokerPlan,
  ExecuteOptions,
  PluginActionOutcome,
  PluginBrokerRequest,
} from "./plugins/broker.js";
export { executePluginAction, planPluginAction } from "./plugins/broker.js";

// ── Recommendations (AC-10) ──────────────────────────────────
//
// Two deterministic sources only: machine gaps (read from the inventory, so
// they can never propose what the grid calls unreachable) and baseline gaps
// (a git-hosted harness.yaml the team extends). Pure — the caller loads and
// parses the baseline.
export type {
  Recommendation,
  RecommendationSource,
  RecommendOptions,
  BaselineCoverageEntry,
} from "./observe/recommendations.js";
export { recommend, baselineCoverage } from "./observe/recommendations.js";

// ── Observe (Task 8): descriptor-driven surface observation ───
//
// Walks each SurfaceDescriptor's detect probes and config stores, resolves
// paths per scope root and injected platform, and reads every store through
// readStore into flat ObservedResources. Thin and lossless: no
// normalization, digests, or cross-scope dedup (Tasks 9–10 stack on this).
export type {
  ObserveOptions,
  ObservedResource,
  SurfaceObservation,
} from "./observe/observe-surface.js";
export { observeSurface, observeAllSurfaces } from "./observe/observe-surface.js";

// ── Observe (Task 9): cross-surface normalization + digests ───
//
// Turns raw ObservedResources into NormalizedResources with cross-surface
// identity keys and secret-safe content digests: the same logical resource
// digests identically regardless of which surface stored it and in what
// shape. Task 10 (gaps/diffs) consumes this directly.
export type { NormalizedResource } from "./observe/normalize.js";
export { normalizeResource, normalizeObservation, SECRET_PLACEHOLDER } from "./observe/normalize.js";

// ── Observe (Task 10): machine inventory (grid / gaps / diffs) ─
//
// Folds normalized observations into the cross-surface machine grid plus
// derived gaps (AC-9) and structural diffs (AC-8). Pure, JSON-serializable
// output — the single engine call the CLI and desktop Machine views render.
export type {
  CellStatus,
  GridCellEntry,
  GridCell,
  GridRow,
  MachineGap,
  MachineDiff,
  FieldDelta,
  MachineInventory,
} from "./observe/machine-inventory.js";
export { computeMachineInventory, buildMachineInventory, observeMachine } from "./observe/machine-inventory.js";
export type {
  ObservationSnapshotMeta,
  StoredResource,
  PluginInstallRecord,
  DriftAcknowledgement,
  DriftAcknowledgementKey,
  ObservationSnapshot,
  CachedDefinitions,
  StateStore,
  TransactionLedger,
  TransactionRecorder,
  TransactionRecord,
} from "./state/store.js";
export {
  STATE_SCHEMA_VERSION,
  STATE_VERSION_PROBES,
  stateSchemaMigrations,
  stateSchemaStatements,
} from "./state/schema.js";
export { recordAppliedTransaction } from "./state/ledger.js";
export type { LedgerEntryInput, LedgerOutcome } from "./state/ledger.js";
export type { CodexMcpValue, CodexMcpReadResult, CodexMcpWrite } from "./codecs/toml-codex.js";
export { writeCodexMcp } from "./codecs/toml-codex.js";
export { isWritableStore, planStoreWrite, resolveWriteStore, unsupportedKindReason } from "./write/write-store.js";
export { planCellAction, syncCliCommand } from "./write/plan-cell-action.js";
export { applyCellAction, applyPluginCellAction, CellActionError } from "./write/apply-cell-action.js";
export { planBulkCopy } from "./write/plan-bulk-copy.js";
export type { BulkCopyItem, BulkCopyOutcome, BulkCopyPlan, BulkCopyRequest } from "./write/plan-bulk-copy.js";
export { planOffSwitch } from "./write/plan-off-switch.js";
export type { OffSwitchPlan, OffSwitchRequest } from "./write/plan-off-switch.js";
export { SETTINGS_KEYS } from "./surfaces/off-switch.js";
export { buildAgentPrompt } from "./write/agent-prompt.js";
export type { AgentPromptOptions } from "./write/agent-prompt.js";
export type { ApplyCellActionOptions, CellActionErrorCode } from "./write/apply-cell-action.js";
export type { CellActionRequest, CellActionPlan } from "./write/plan-cell-action.js";
export type { StoreEdit, StoreWritePlan, PlannedFileChange } from "./write/write-store.js";
export { readCodexMcp, readCodexPlugins, readCodexMarketplaces } from "./codecs/toml-codex.js";
export type {
  CodexPluginsReadResult,
  CodexMarketplacesReadResult,
} from "./codecs/toml-codex.js";

// Plugin/marketplace enumeration (AC-4). Shared value shapes plus the
// Claude Code codec; Codex's live in toml-codex.ts beside its MCP reader.
export type {
  PluginInstallScope,
  PluginStoreValue,
  MarketplaceValue,
} from "./codecs/plugin-shapes.js";
export type {
  ClaudePluginEntry,
  ClaudePluginsReadResult,
  MarketplacesReadResult,
} from "./codecs/json-claude-plugins.js";
export { readClaudePlugins, readClaudeMarketplaces } from "./codecs/json-claude-plugins.js";
export type { OpenCodeMcpValue, OpenCodeMcpReadResult } from "./codecs/json-opencode.js";
export { readOpenCodeMcpConfig } from "./codecs/json-opencode.js";

// ── Fix (WP-2.3): drift diff + repair engine ──────────────────
//
// Detects when a tool's deployed config has diverged from harness.yaml,
// classifies why (missing / modified-inside-markers / user-modified-outside
// / orphaned), and builds a dry-run FixPlan that repairs everything except
// user-authored content outside harness marker blocks — that is NEVER
// auto-touched. Node-agnostic — only touches disk through FsProvider;
// applyFix's caller supplies the backup timestamp (core never calls
// Date.now()).
export type {
  DriftClass,
  DriftItem,
  DriftReport,
  FixPlan,
  FixFileChange,
  FixOperation,
  ApplyFixResult,
} from "./fix/types.js";
export type { ApplyFixContext } from "./fix/apply.js";
export { detectDrift } from "./fix/index.js";
export { buildFixPlan } from "./fix/plan.js";
export { applyFix } from "./fix/apply.js";
export {
  detectInstructionDrift,
  classifyInstructionFile,
  stripAllMarkerBlocks,
  toDriftReport,
} from "./fix/detect.js";

// ── Fleet (WP-2.4): cross-scope status aggregation ────────────
//
// Composes existing detect() + detectDrift() across every registered
// adapter and every caller-supplied scope (project root, or the user's
// global config root) into one serializable FleetReport. No new detection
// or drift-classification logic — pure aggregation. This is the stable
// contract the CLI's `status` command and the desktop Fleet page consume.
export type {
  FleetScopeKind,
  FleetScope,
  FleetStatus,
  FleetCell,
  FleetRow,
  FleetSummaryCounts,
  FleetReport,
  FleetScopeInput,
  BuildFleetReportContext,
} from "./fleet/index.js";
export { buildFleetReport } from "./fleet/index.js";

// ── Surfaces (cross-harness config management, D1) ───────────
//
// The Surface registry: pure per-surface path/binary/store metadata that
// keys the portability engine. `SurfaceId` is the engine's key type
// everywhere (the former `TargetPlatform` union was re-keyed onto it).
export type {
  SurfaceId,
  CompileSurfaceId,
  ProductFamily,
  SurfaceScope,
  StoreFormatId,
  MarketplaceFormatId,
  MarketplaceStore,
  PlatformPathOverrides,
  PluginInstallModel,
  ConfigStore,
  DetectProbe,
  SurfaceDescriptor,
} from "./surfaces/types.js";
export { SURFACE_IDS, COMPILE_SURFACE_IDS, PRODUCT_FAMILIES, isCompileSurface, TARGET_ALIASES, resolveTargetAlias, SURFACE_ALIASES, resolveSurfaceAlias, RENAMED_SURFACE_IDS, resolveRenamedSurfaceId, surfaceSpellings, FAMILY_ALIASES, resolveFamilyAlias } from "./surfaces/types.js";
export { SURFACES, PRIORITY_SURFACES, getSurface } from "./surfaces/registry.js";
export { resolveSurfaces, getSurfaceFrom, staleSurfaces } from "./surfaces/resolve.js";
export { PUBLISHER_KEYS, releaseSnapshot } from "./definitions/publisher-keys.js";
export { HttpsFetcher } from "./definitions/fetcher.js";
export { resolveDefinitions, DEFAULT_TTL_MS } from "./definitions/resolve.js";
export type {
  CachedDefinitions as CachedDefinitionsEntry,
  DefinitionsStore,
  ResolveDefinitionsOptions,
  ResolvedDefinitions,
} from "./definitions/resolve.js";

// ── Definitions bundle (cross-harness config management, D7) ─────
//
// Serialization format v1 for the compiled surface-definitions bundle:
// pure construct/validate of the JSON payload. Remote fetch, Ed25519
// signing/verification, and monotonic bundleNumber enforcement are M4;
// M1 loads the bundle from disk or memory.
export type { DefinitionsBundle } from "./definitions/bundle.js";
export { BUNDLE_FORMAT_VERSION, BundleError, toBundle, fromBundle } from "./definitions/bundle.js";

// ── Definitions feed (AC-25/AC-26, ADR 0004) ─────────────────
//
// Remote, signature-verified surface definitions with a release-bundled
// snapshot as fallback. Verification precedes parsing, a valid signature is
// not sufficient (anti-rollback), and every fallback states its reason. The
// Fetcher and SignatureVerifier are injected — core imports no crypto or
// network driver, which is why a bare node:crypto import once broke four
// packaged desktop routes.
export type {
  Fetcher,
  FetchResult,
  SignatureVerifier,
} from "./definitions/providers.js";
export type {
  DefinitionsSource,
  FeedOptions,
  LoadedDefinitions,
  PublisherKey,
  SignedArtifact,
} from "./definitions/feed.js";
export { loadDefinitions } from "./definitions/feed.js";

// ── Whole-harness portability (Protocol v2) ──────────────────
export type {
  HarnessScope,
  HarnessResourceKind,
  ReleaseDigest,
  ResourceIdentity,
  SourceRevision,
  ResourceProvenance,
  HarnessResource,
  LayeredHarnessProfile,
  PolicyViolation,
  LayerResolutionResult,
  CapabilityLevel,
  LifecycleOperation,
  TargetResourceCapability,
  LossItem,
  LossReport,
  ConflictResolution,
  ReconciliationConflict,
  ReconciliationDirection,
  ReconciliationOperation,
  ReconciliationPlan,
  ReconciliationResolution,
  OwnershipFingerprint,
  PortabilityState,
  RedactionFinding,
  InventorySnapshot,
  TransactionFileChange,
  TransactionResult,
  TransactionManifest,
  TransactionRootId,
  CapsuleDependency,
  CapsuleManifest,
  CapsuleValidationFinding,
  CapsuleValidationResult,
} from "./portability/types.js";
export { HARNESS_SCOPE_ORDER, HARNESS_RESOURCE_KINDS } from "./portability/types.js";
export {
  stableSerialize,
  digestValue,
  resourceIdentityKey,
  resourceAliasKey,
  resourcesEqual,
  profileToResources,
  resourcesToProfile,
  migrateHarnessV1ToV2,
} from "./portability/resource-model.js";
export type { MigrationPreview } from "./portability/resource-model.js";
export {
  LEGACY_SURFACE_RENAMES,
  canonicalizeVendorKeys,
  migrateHarnessV2ToV21,
  migrateToCurrent,
} from "./portability/migrate-v21.js";
export { mergePolicyCeilings, evaluatePolicy, resolveProfileLayers, layerFingerprint } from "./portability/layers.js";
export {
  PORTABLE_RESOURCE_KINDS,
  isDisplayOnlyKind,
  TARGET_CAPABILITY_MATRIX,
  buildCapabilityMatrix,
  getTargetCapability,
  capabilityForResource,
  buildLossReport,
  assertCapabilityMatrixComplete,
} from "./portability/capabilities.js";
export { reconcileResources, resolveReconciliationPlan } from "./portability/reconcile.js";
export { applyFileTransaction, rollbackFileTransaction } from "./portability/transaction.js";
export type { TransactionContext, TransactionRoot } from "./portability/transaction.js";
export {
  createHomeTransactionRoot,
  homeWriteScope,
  projectWriteScope,
  isWritableHomePath,
} from "./surfaces/write-scope.js";
export type { HomeWriteScope } from "./surfaces/write-scope.js";
export { homeReadScope, isReadableHomePath, detectionTargets } from "./surfaces/read-scope.js";
export type { HomeReadScope } from "./surfaces/read-scope.js";
export {
  EMPTY_PORTABILITY_STATE,
  readPortabilityState,
  writePortabilityState,
  nextPortabilityState,
} from "./portability/state.js";
export { redactInventoryConfig, buildInventorySnapshot } from "./portability/inventory.js";
export type {
  SecretSanitizationFinding,
  SecretSanitizationResult,
} from "./portability/secrets.js";
export { referenceNativeSecrets, sanitizeCapturedSecrets, uniqueVariableName, variableNames, variableBase, MAX_VARIABLE_NAME_LENGTH } from "./portability/secrets.js";
export {
  REDACTED,
  redactText,
  redactForDisplay,
  redactFieldForDisplay,
  redactFileContent,
  parseErrorMessage,
} from "./portability/redact.js";
export { buildProfileShare, buildProfilePrompt } from "./portability/share.js";
export type { ProfileShare } from "./portability/share.js";
export {
  createCapsuleManifest,
  validateCapsule,
  collectCapsuleFiles,
} from "./portability/capsule.js";
export type { CapsuleFile } from "./portability/capsule.js";

// ── Telemetry (pure) ─────────────────────────────────────────
//
// Opt-out resolution, event builder and validator. No node: imports, so the
// desktop webview and functions/t.ts can use them. File state is in ./node.
export type {
  TelemetryApp,
  TelemetryArch,
  TelemetryEvent,
  TelemetryOs,
  TelemetryReason,
  TelemetryState,
} from "./telemetry/index.js";
export {
  TELEMETRY_FIELDS,
  buildEvent,
  resolveTelemetry,
  utcDay,
  validateEvent,
} from "./telemetry/index.js";

// ── Marketplace index records ────────────────────────────────
// Shapes and signed bytes only; signature checks are in "./node".
export { SIGNING_PREFIX, canonicalJson, signedBytes } from "./index-records/records.js";
export type {
  BlocklistEntry,
  BlocklistPayload,
  IndexItemKind,
  ScanStatus,
  SignedEnvelope,
  SignedKind,
  SignedVersionRecord,
} from "./index-records/records.js";

// Newer versions of installed skills
export { DEFAULT_INDEX_URL } from "./index-records/trust.js";
export { SKILLS_CLI_LOCK, harnessSkills, skillsCliSkills, updateCommand } from "./updates/tracked.js";
export type { TrackedSkill } from "./updates/tracked.js";
export { UpdateError, checkSkillUpdate, fetchSkillVersion, installedDigest } from "./updates/versions.js";
export type { IndexOptions, SkillFiles, SkillUpdate, SkillVersion, UpdateState } from "./updates/versions.js";
export { SKILL_PINS_FILE, isSkillPinned, parseSkillPins, setSkillPin } from "./updates/pins.js";
export type { SkillPin } from "./updates/pins.js";

// Git repositories added as skill sources
export {
  SKILL_SOURCES_FILE,
  formatSkillSources,
  parseSkillSources,
  sameSource,
  skillNews,
  skillSourceFrom,
  skillSourceLabel,
  sourceSkill,
  unwritableReason,
  withInstalled,
  withSeen,
} from "./sources/skill-sources.js";
export type { InstalledFromSource, SkillSource, SourceSkill } from "./sources/skill-sources.js";
export { planSkillInstall, skillHolders } from "./sources/plan-skill-install.js";
export type { SkillInstallItem, SkillInstallPlan } from "./sources/plan-skill-install.js";
export { skillSourceRefusal } from "./portability/source-policy.js";
