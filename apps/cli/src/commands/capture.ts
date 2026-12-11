import { basename, resolve } from "node:path";
import { stringify } from "yaml";
import {
  CURRENT_PROTOCOL_VERSION,
  PERSONAL_PROFILE_PATH,
  applyFileTransaction,
  importProjectValidated,
  parseHarness,
  redactForDisplay,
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
  const hostFs = new NodeFsProvider();
  const root = scope === "personal" ? await hostFs.homedir() : resolve(".");
  const defaultOutput = scope === "personal" ? resolve(root, PERSONAL_PROFILE_PATH) : resolve(root, "harness.yaml");
  const output = resolve(flags.output ?? defaultOutput);
  const fs = new NodeFsProvider(root);
  const before = await readOptional(output);
  // Capturing the personal profile at its default output merges into the
  // legacy file when only that exists; the write still goes to the new path.
  let priorText = before;
  if (scope === "personal" && !flags.output && before === null) {
    const source = await resolvePersonalProfile(root);
    announcePersonalProfile(source);
    if (source.legacy) {
      priorText = await readOptional(source.readPath);
    }
  }
  const captured = await importProjectValidated({
    fs,
    name: basename(root),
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
  const merged = prior
    ? {
        ...prior,
        ...captured.harnessConfig,
        version: CURRENT_PROTOCOL_VERSION,
        scope,
        metadata: prior.metadata ?? captured.harnessConfig.metadata,
        ...(prior.plugins ? { plugins: prior.plugins } : {}),
        ...(prior.env ? { env: prior.env } : {}),
        ...(prior["architectural-constraints"] ? { "architectural-constraints": prior["architectural-constraints"] } : {}),
        ...(prior.policy ? { policy: prior.policy } : {}),
        ...(prior.extends ? { extends: prior.extends } : {}),
      }
    : { ...captured.harnessConfig, version: CURRENT_PROTOCOL_VERSION, scope };
  const sanitized = sanitizeCapturedSecrets(merged);
  const yaml = stringify(sanitized.config, { lineWidth: 0 });

  const preview = {
    scope,
    output,
    adapters: redactForDisplay(captured.findings.adapters).filter((adapter) => adapter.detected || adapter.found.length > 0),
    conflicts: redactForDisplay(captured.provenance.conflicts),
    credentialReferencesCreated: sanitized.findings,
    changed: before !== yaml,
  };
  if (flags.json) console.log(JSON.stringify(preview, null, 2));
  else {
    console.log(`Capture ${scope}: ${preview.adapters.length} harness adapter(s), ${sanitized.findings.length} credential value(s) externalized.`);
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
