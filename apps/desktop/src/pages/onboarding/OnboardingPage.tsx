import { useCallback, useEffect, useRef, useState } from "react";
import { homeDir } from "@tauri-apps/api/path";
import { importMachine } from "@harness-kit/core";
import type { ImportProjectResult } from "@harness-kit/core";
import { TauriFsProvider } from "../../lib/harness-fs";
import { Modal, Button, DiffViewer } from "@harness-kit/ui";
import { writeHarnessFile, readHarnessFile, grantProjectScope } from "../../lib/tauri";
import { loadedDigest } from "../../lib/loaded-digest";
import { lineDiff, collapseToHunks } from "../drift/line-diff";
import { getCurrentProjectDir } from "../../lib/project-dir";
import { errorDetails } from "../../lib/error-details";
import { OnboardingFlow, type OnboardingStep } from "./OnboardingFlow";
import { buildSprawlReveal, withInventorySections, type SprawlReveal } from "./onboarding-data";
import { importPersonalHarness } from "../../lib/personal-inventory";

export interface OnboardingPageProps {
  /** Called once the user has confirmed (write or explore read-only) — dismisses the wizard. */
  onFinish: () => void;
  /**
   * Where a finished scan lands. Machine's first-run step opens the flow at
   * "preview": the grid behind it already showed what the reveal would.
   */
  startAt?: "reveal" | "preview";
}

/**
 * Data-fetching wrapper for the first-run onboarding wizard (DESIGN.md
 * §6.3). Runs the real `importMachine()` scan over the Tauri FsProvider —
 * global config roots (home dir) plus the user's current project dir when
 * one is tracked — and feeds the result to the presentational
 * `OnboardingFlow`. Split into a data-fetching wrapper and a presentational
 * view (the same pattern used by Machine) so the flow can be
 * screenshot-tested with fixture data with no live backend.
 */
/** Where `write_harness_file` puts the file; the only path onboarding can overwrite. */
const WRITE_TARGET = "~/.harness/harness.yaml";

export default function OnboardingPage({ onFinish, startAt = "reveal" }: OnboardingPageProps) {
  const [step, setStep] = useState<OnboardingStep>("scan");
  const [scanSeconds, setScanSeconds] = useState<number | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportProjectResult | null>(null);
  const [reveal, setReveal] = useState<SprawlReveal | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  // Set when the target file already exists with different content (AC-51).
  const [conflict, setConflict] = useState<{ existing: string; fromLegacy: boolean } | null>(null);
  const startedAt = useRef<number>(Date.now());
  // Bumped by Retry; the scan effect is keyed on it so a rerun goes back
  // through the scan step (AC-32). handleRetry resets the scan state.
  const [scanRun, setScanRun] = useState(0);

  useEffect(() => {
    let cancelled = false;
    startedAt.current = Date.now();

    async function runScan() {
      try {
        const home = await homeDir();
        const projectDir = getCurrentProjectDir();
        // Scan the global config root first — importProject's synthesizer
        // merges every adapter fragment it finds under a single FsProvider
        // root, so the project dir (when tracked) is scanned as a second,
        // separate pass and its findings are merged in below. The tracked
        // project dir comes from lib/project-dir.ts (getCurrentProjectDir),
        // the store behind the title-bar selector that Machine, Drift and
        // Compile also read (specs/ux-consolidation/design.md D9).
        const globalResult = await importMachine({ fs: new TauriFsProvider(home) });

        let combined = globalResult;
        if (projectDir && projectDir !== home) {
          try {
            // The static Tauri FS capability only lists known harness config
            // roots under $HOME — an arbitrary project dir needs its runtime
            // scope granted first (same requirement as Machine).
            await grantProjectScope(projectDir);
            const projectResult = await importMachine({ fs: new TauriFsProvider(projectDir) });
            combined = mergeImportResults(globalResult, projectResult);
          } catch {
            // A stale/deleted project dir, or a scope grant failure, shouldn't
            // take down the whole scan — fall back to the global-only result.
          }
        }

        // AC-56: the file written comes from the machine inventory the grid
        // shows; the scan above only supplies the reveal and the sections the
        // inventory does not cover.
        const inventory = await importPersonalHarness();
        combined = withInventorySections(combined, inventory.harnessConfig);

        if (cancelled) return;
        const elapsed = Math.max(0.1, (Date.now() - startedAt.current) / 1000);
        setScanSeconds(Math.round(elapsed * 10) / 10);
        setResult(combined);
        setReveal(buildSprawlReveal(combined));
      } catch (err) {
        // The failed step shows this behind Details (AC-20).
        if (!cancelled) setScanError(errorDetails(err));
      }
    }

    runScan();
    return () => {
      cancelled = true;
    };
  }, [scanRun]);

  // Auto-advance from the scan step once it completes (success or error) —
  // the error is still shown, just on the reveal-adjacent step so the user
  // isn't stuck on a permanent progress screen.
  useEffect(() => {
    if (step !== "scan") return;
    if (scanSeconds === null && scanError === null) return;
    // A failed scan always lands on the reveal step, which owns the error.
    const t = setTimeout(() => setStep(scanError ? "reveal" : startAt), scanError ? 0 : 500);
    return () => clearTimeout(t);
  }, [step, scanSeconds, scanError, startAt]);

  const handleAdvance = useCallback(() => {
    setStep((s) => (s === "reveal" ? "preview" : s === "preview" ? "confirm" : s));
  }, []);

  const handleWriteAndFinish = useCallback(async () => {
    if (!result) return;
    setWriting(true);
    setWriteError(null);
    try {
      // AC-51: never replace an existing harness.yaml unseen. A read failure
      // aborts the write rather than risk clobbering a file we couldn't read.
      const current = await readHarnessFile();
      // A profile read from the legacy ~/.claude/harness.yaml is an existing
      // profile too: the user sees the diff before it is superseded.
      const fromLegacy = current.found && current.legacy_claude_file === true;
      if (current.found && (current.path === WRITE_TARGET || fromLegacy)) {
        // Identical content at the target needs no write; identical content at
        // the legacy path still has to be written to the new one.
        if (!fromLegacy && current.content === result.harnessYaml) {
          onFinish();
          return;
        }
        setConflict({ existing: current.content ?? "", fromLegacy });
        return;
      }
      await writeHarnessFile(result.harnessYaml);
      onFinish();
    } catch (err) {
      setWriteError(errorDetails(err));
    } finally {
      setWriting(false);
    }
  }, [result, onFinish]);

  const handleKeepExisting = useCallback(() => {
    setConflict(null);
    onFinish();
  }, [onFinish]);

  const handleReplace = useCallback(async () => {
    if (!result || !conflict) return;
    setWriting(true);
    setWriteError(null);
    try {
      // Rust backs up the existing file before replacing it, and refuses when
      // it no longer matches the digest of the file the user was shown.
      // The digest is of the file at the write target; the legacy file is not
      // the target, so nothing is checked and nothing there is overwritten.
      await writeHarnessFile(
        result.harnessYaml,
        conflict.fromLegacy ? undefined : await loadedDigest(conflict.existing),
      );
      setConflict(null);
      onFinish();
    } catch (err) {
      setConflict(null);
      setWriteError(errorDetails(err));
    } finally {
      setWriting(false);
    }
  }, [result, conflict, onFinish]);

  const handleRetry = useCallback(() => {
    setScanError(null);
    setScanSeconds(null);
    setStep("scan");
    setScanRun((n) => n + 1);
  }, []);

  const handleSkip = useCallback(() => {
    // Nothing is written; the caller marks the welcome as seen (AC-33).
    onFinish();
  }, [onFinish]);

  const handleExploreReadOnly = useCallback(() => {
    // Nothing is written — see DESIGN.md §6.3 CTA copy. Just dismiss.
    onFinish();
  }, [onFinish]);

  return (
    <>
      <OnboardingFlow
        step={step}
        scanSeconds={scanSeconds}
        scanError={scanError}
        reveal={reveal}
        harnessYaml={result?.harnessYaml ?? null}
        writing={writing}
        writeError={writeError}
        onAdvance={handleAdvance}
        onWriteAndFinish={handleWriteAndFinish}
        onExploreReadOnly={handleExploreReadOnly}
        onSkip={handleSkip}
        onRetry={handleRetry}
      />
      <Modal
        open={conflict !== null}
        onClose={handleKeepExisting}
        title="harness.yaml already exists"
        footer={
          <>
            <Button variant="primary" onClick={handleKeepExisting} disabled={writing}>
              Keep existing
            </Button>
            <Button variant="ghost" onClick={handleReplace} disabled={writing}>
              {writing ? "Replacing…" : "Replace (backup kept)"}
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 12.5, color: "var(--fg-subtle)", marginBottom: 10 }}>
          {conflict?.fromLegacy ? (
            <>
              Your profile is at ~/.claude/harness.yaml and differs from what onboarding would write.
              Replacing writes the new profile to {WRITE_TARGET}. The old file is left as is; nothing is
              overwritten there.
            </>
          ) : (
            <>
              {WRITE_TARGET} differs from what onboarding would write. Replacing first copies the current
              file to ~/.harness/backups/user/&lt;timestamp&gt;/.harness/harness.yaml, not next to the file.
            </>
          )}
        </p>
        {conflict && result && (
          <DiffViewer lines={collapseToHunks(lineDiff(conflict.existing, result.harnessYaml))} />
        )}
      </Modal>
    </>
  );
}

/**
 * Merge two importMachine() results (global scope + project scope) into one
 * for display purposes: union the per-adapter findings (dedupe by file) and
 * concatenate provenance conflicts. The synthesized harnessYaml/harnessConfig
 * from the global pass is kept — this mirrors "global config is the source of
 * truth, project just adds visibility into what's also configured there"
 * rather than silently picking one scope's YAML over the other. The caller
 * then replaces its MCP servers and permissions with the machine inventory's
 * (`withInventorySections`, AC-56) before anything is written.
 */
function mergeImportResults(
  a: ImportProjectResult,
  b: ImportProjectResult,
): ImportProjectResult {
  const adaptersById = new Map(a.findings.adapters.map((s) => [s.adapter, s]));
  for (const summary of b.findings.adapters) {
    const existing = adaptersById.get(summary.adapter);
    if (!existing) {
      adaptersById.set(summary.adapter, summary);
      continue;
    }
    const seenFiles = new Set(existing.found.map((f) => f.file));
    const mergedFound = [...existing.found, ...summary.found.filter((f) => !seenFiles.has(f.file))];
    const seenSkipped = new Set(existing.skipped.map((s) => s.file));
    const mergedSkipped = [...existing.skipped, ...summary.skipped.filter((s) => !seenSkipped.has(s.file))];
    adaptersById.set(summary.adapter, {
      ...existing,
      detected: existing.detected || summary.detected,
      found: mergedFound,
      skipped: mergedSkipped,
      warnings: [...new Set([...existing.warnings, ...summary.warnings])],
    });
  }

  return {
    ...a,
    findings: { adapters: [...adaptersById.values()] },
    provenance: {
      entries: [...a.provenance.entries, ...b.provenance.entries],
      conflicts: [...a.provenance.conflicts, ...b.provenance.conflicts],
    },
  };
}
