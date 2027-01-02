import { inferredProfileName } from "./profile-name.js";
import { resolve } from "node:path";
import { stringify } from "yaml";
import {
  CURRENT_PROTOCOL_VERSION,
  PERSONAL_PROFILE_PATH,
  applyFileTransaction,
  importProjectValidated,
  parseHarness,
  redactForDisplay,
  describeRemovedSecrets,
  sanitizeCapturedSecrets,
  validateHarness,
} from "@harness-kit/core";
import type { HarnessScope } from "@harness-kit/core";
import { NodeFsProvider } from "@harness-kit/core/node";
import {
  announcePersonalProfile,
  readOptional,
  relativeInside,
  resolvePersonalProfile,
  timestamp,
} from "./portability-common.js";

interface CaptureFlags {
  scope?: HarnessScope;
  output?: string;
  portable?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  force?: boolean;
  json?: boolean;
}

export async function captureCommand(flags: CaptureFlags): Promise<void> {
  const scope = flags.scope ?? "project";
  if (!["personal", "project", "session"].includes(scope)) {
    throw new Error(`unsupported capture scope '${scope}'; expected personal, project, or session`);
  }
  if (flags.portable && scope !== "project") throw new Error("--portable requires project scope");
  const hostFs = new NodeFsProvider();
  const root = scope === "personal" ? await hostFs.homedir() : resolve(".");
  const defaultOutput = flags.portable ? resolve(root, "harness.portable.yaml") : scope === "personal" ? resolve(root, PERSONAL_PROFILE_PATH) : resolve(root, "harness.yaml");
  const output = resolve(flags.output ?? defaultOutput);
  const fs = new NodeFsProvider(root);
  const before = await readOptional(output);
  if (flags.portable && before !== null && resolve(root, "harness.yaml") === output) {
    throw new Error("Use a separate output file to preserve the existing Kit profile.");
  }
  // Capturing the personal profile at its default output merges into the
  // legacy file when only that exists; the write still goes to the new path.
  // A portable export starts with the project file when present. Reading
  // native files in its place would lose plugins, policy and other intent.
  const projectText = flags.portable ? await readOptional(resolve(root, "harness.yaml")) : null;
  let priorText = flags.portable ? null : before;
  if (scope === "personal" && !flags.output && before === null) {
    const source = await resolvePersonalProfile(root);
    announcePersonalProfile(source);
    if (source.legacy) {
      priorText = await readOptional(source.readPath);
    }
  }
  const project = projectText === null ? null : parseHarness(projectText).config;
  if (project) {
    const validation = validateHarness(project);
    if (!validation.valid) throw new Error("Cannot export invalid harness.yaml: " + validation.errors.map(e => e.message).join("\n"));
    if (project.scope && project.scope !== "project") throw new Error("--portable requires a project profile");
  }
  const captured = project ? {
    harnessConfig: project,
    findings: { adapters: [] },
    provenance: { conflicts: [] },
  } : await importProjectValidated({
    fs,
    name: inferredProfileName(root),
    description: `Captured ${scope} harness configuration.`,
  });
  let prior: ReturnType<typeof parseHarness>["config"] | null = null;
  if (priorText) {
    try {
      const parsed = parseHarness(priorText).config;
      if (validateHarness(parsed).valid) prior = parsed;
    } catch {
      // Invalid prior files are never merged into a capture.
    }
  }
  const merged = project ?? (prior
    ? {
        ...prior,
        ...captured.harnessConfig,
        version: CURRENT_PROTOCOL_VERSION,
        scope,
        metadata: prior.metadata ?? captured.harnessConfig.metadata,
        ...(prior.plugins ? { plugins: prior.plugins } : {}),
        ...(prior.env ? { env: [
          ...prior.env,
          ...(captured.harnessConfig.env ?? []).filter(entry => !prior.env?.some(existing => existing.name === entry.name)),
        ] } : {}),
        ...(prior["architectural-constraints"] ? { "architectural-constraints": prior["architectural-constraints"] } : {}),
        ...(prior.policy ? { policy: prior.policy } : {}),
        ...(prior.extends ? { extends: prior.extends } : {}),
      }
    : { ...captured.harnessConfig, version: CURRENT_PROTOCOL_VERSION, scope });
  const sanitized = sanitizeCapturedSecrets(merged);
  const config = sanitized.config;
  const omitted = flags.portable ? Object.keys(config.vendor ?? {}).map(id => "vendor." + id) : [];
  if (flags.portable) {
    delete config.vendor;
    delete config.scope;
    config.version = "1";
    config.$schema = "https://harnessprotocol.io/schema/v1/harness.schema.json";
  }
  const validation = validateHarness(config);
  if (!validation.valid) throw new Error(validation.errors.map(e => e.path + ": " + e.message).join("\n"));
  const yaml = stringify(config, { lineWidth: 0 });

  const preview = {
    scope,
    version: config.version,
    source: project ? "harness.yaml" : "native",
    omitted,
    output,
    adapters: redactForDisplay(captured.findings.adapters).filter((adapter) => adapter.detected || adapter.found.length > 0),
    conflicts: redactForDisplay(captured.provenance.conflicts),
    credentialReferencesCreated: sanitized.findings,
    credentialsRemoved: sanitized.removed,
    changed: before !== yaml,
  };
  if (flags.json) console.log(JSON.stringify(preview, null, 2));
  else {
    if (omitted.length) console.log("Omitted from portable v1 output: " + omitted.join(", "));
    if (project) console.log("Exporting harness.yaml as Protocol v1.");
    else console.log(`Capture ${scope}: ${preview.adapters.length} harness adapter(s), ${sanitized.findings.length} credential value(s) externalized.`);
    for (const line of describeRemovedSecrets(sanitized.removed)) console.log(line);
    console.log(`${flags.yes && !flags.dryRun ? "Output" : "Would write"}: ${output}`);
  }
  if (flags.dryRun || !flags.yes || before === yaml) return;
  if (before !== null && !flags.force) {
    throw new Error(`${output} exists; preview with --dry-run or replace it with --force`);
  }

  const result = await applyFileTransaction(
    [{ path: relativeInside(root, output), before, after: yaml }],
    { fs, timestamp: timestamp() },
  );
  if (!result.committed) throw new Error(result.error ?? "capture transaction failed");
  if (!flags.json) console.log(`Captured to ${output}; rollback manifest: ${resolve(root, result.manifestPath)}`);
}
