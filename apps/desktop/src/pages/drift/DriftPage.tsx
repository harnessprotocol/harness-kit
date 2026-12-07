import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useToast } from "../../components/ToastProvider";
import {
  buildDriftScopes,
  collectDrift,
  describeScopes,
  driftItemKey,
  summarizeDrift,
  type DriftSummary,
  type ScopeStatus,
  type ScopedDriftItem,
} from "./drift-data";
import { isRepairable } from "./classification";
import { FixPreviewModal } from "./FixPreviewModal";
import { DriftView } from "./DriftView";
import {
  acknowledgeDriftItem,
  migrateDriftAcknowledgements,
  unacknowledgeDriftItem,
  getAcknowledgedDriftItems,
  readHarnessFile,
} from "../../lib/tauri";
import { errorDetails } from "../../lib/error-details";
import { appDataDir, join as joinPath } from "@tauri-apps/api/path";
import { harnessParam } from "../fleet/adapter-meta";
import { buildDesktopPortabilitySnapshot, type DesktopPortabilitySnapshot } from "../fleet/portability-data";
import { useProjectDir } from "../../lib/project-dir";
import { LEGACY_CLAUDE_IGNORED_NOTICE, LEGACY_CLAUDE_PROFILE_NOTICE } from "../../lib/legacy-harness-notice";

export type { DriftSummary };

/**
 * What the Rust reader says about the legacy files, from one read: whether a
 * ~/harness.yaml exists (existence only, never read) and notices about the
 * legacy ~/.claude/harness.yaml (read as a fallback, or ignored beside the
 * new file).
 */
async function readLegacyFlags(): Promise<{ homeFile: boolean; claudeNotes: string[] }> {
  try {
    const result = await readHarnessFile();
    const claudeNotes =
      result.legacy_claude_file === true
        ? [LEGACY_CLAUDE_PROFILE_NOTICE]
        : result.legacy_claude_ignored === true
          ? [LEGACY_CLAUDE_IGNORED_NOTICE]
          : [];
    return { homeFile: result.legacy_home_file === true, claudeNotes };
  } catch {
    // Notices are a courtesy; Drift's own statuses already say what it could read.
    return { homeFile: false, claudeNotes: [] };
  }
}

export interface DriftPageProps {
  /** Rendered inside the Machine view (AC-18) rather than as a page. */
  embedded?: boolean;
  /**
   * Called after each successful scan and on every acknowledgement change.
   * Never before the first scan lands, and a failed scan does not report, so
   * a caller holding no summary knows Drift has not scanned.
   */
  onSummary?: (summary: DriftSummary) => void;
}

export default function DriftPage({ embedded = false, onSummary }: DriftPageProps = {}) {
  const [searchParams] = useSearchParams();
  const harnessFilter = harnessParam(searchParams);
  // The title bar's project (AC-17); a change rescans.
  const [projectDir] = useProjectDir();

  const [entries, setEntries] = useState<ScopedDriftItem[]>([]);
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fixTarget, setFixTarget] = useState<ScopedDriftItem[] | null>(null);
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const [portability, setPortability] = useState<DesktopPortabilitySnapshot | null>(null);
  const [scanned, setScanned] = useState(false);
  const [scopeStatuses, setScopeStatuses] = useState<ScopeStatus[]>([]);
  const [legacyHomeFile, setLegacyHomeFile] = useState(false);
  const [legacyNotes, setLegacyNotes] = useState<string[]>([]);

  // The app's one toast stack (AppLayout's ToastProvider, always-mounted live region).
  const pushToast = useToast();

  // Only the latest scan lands: a project change can start one while another runs.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const scopes = await buildDriftScopes(projectDir);
      const home = scopes.find((scope) => scope.kind === "global")?.root;
      const project = scopes.find((scope) => scope.kind === "project")?.root;
      // AC-37: acknowledgements moved to the shared harness.db. Copy anything
      // the desktop's own database still holds BEFORE reading, so a user who
      // acknowledged items before the move does not see them all resurface.
      // Idempotent, never deletes the source, and a failure here must not
      // stop drift from rendering — worst case some items reappear.
      await appDataDir()
        .then((dir) => joinPath(dir, "comparator.db"))
        .then((legacy) => migrateDriftAcknowledgements(legacy))
        .catch(() => 0);
      const [{ collected, statuses }, ackRows, portabilitySnapshot] = await Promise.all([
        collectDrift(scopes).then(async (collected) => ({
          collected,
          statuses: await describeScopes(scopes, collected),
        })),
        getAcknowledgedDriftItems().catch(() => []),
        home ? buildDesktopPortabilitySnapshot(home, project) : Promise.resolve(null),
      ]);
      if (seq !== loadSeq.current) return;
      setEntries(collected);
      setScopeStatuses(statuses);
      const legacy = await readLegacyFlags();
      if (seq !== loadSeq.current) return;
      setLegacyHomeFile(statuses.some((s) => s.scope.kind === "global" && s.state === "no-file") && legacy.homeFile);
      setLegacyNotes(legacy.claudeNotes);
      setPortability(portabilitySnapshot);
      setAcknowledged(
        new Set(ackRows.map((a) => [a.scopeRoot, a.adapter, a.path, a.harnessName, a.slot].join("::"))),
      );
      setScanned(true);
    } catch (err) {
      if (seq === loadSeq.current) setError(errorDetails(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [projectDir]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!scanned || !onSummary) return;
    onSummary(summarizeDrift(entries, acknowledged));
  }, [scanned, entries, acknowledged, onSummary]);

  const filtered = useMemo(
    () => (harnessFilter ? entries.filter((e) => e.item.adapter === harnessFilter) : entries),
    [entries, harnessFilter],
  );

  async function handleAcknowledge(entry: ScopedDriftItem) {
    const key = driftItemKey(entry.scope, entry.item);
    try {
      await acknowledgeDriftItem({
        scopeRoot: entry.scope.root,
        adapter: entry.item.adapter,
        path: entry.item.path,
        harnessName: entry.item.harnessName,
        slot: entry.item.slot,
      });
      setAcknowledged((prev) => new Set(prev).add(key));
      pushToast({ title: "Acknowledged", message: entry.item.path, variant: "info" });
    } catch (err) {
      pushToast({ title: "Couldn't acknowledge", message: errorDetails(err), variant: "danger" });
    }
  }

  async function handleUnacknowledge(entry: ScopedDriftItem) {
    const key = driftItemKey(entry.scope, entry.item);
    try {
      await unacknowledgeDriftItem({
        scopeRoot: entry.scope.root,
        adapter: entry.item.adapter,
        path: entry.item.path,
        harnessName: entry.item.harnessName,
        slot: entry.item.slot,
      });
      setAcknowledged((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    } catch (err) {
      pushToast({ title: "Couldn't update", message: errorDetails(err), variant: "danger" });
    }
  }

  function handleFixApplied() {
    pushToast({ title: "Fix applied", message: "Re-scanning…", variant: "success" });
    load();
  }

  return (
    <>
      <DriftView
      embedded={embedded}
             entries={entries}
        filteredEntries={filtered}
        acknowledged={acknowledged}
        loading={loading}
        error={error}
        harnessFilter={harnessFilter}
        showAcknowledged={showAcknowledged}
        onToggleShowAcknowledged={() => setShowAcknowledged((v) => !v)}
        onFixAll={() => setFixTarget(filtered.filter((e) => isRepairable(e.item.class)))}
        onFixOne={(entry) => setFixTarget([entry])}
        onAcknowledge={handleAcknowledge}
        onUnacknowledge={handleUnacknowledge}
        onRescan={load}
        portability={portability}
        scopeStatuses={scopeStatuses}
        legacyHomeFile={legacyHomeFile}
        legacyNotes={legacyNotes}
      />

      <FixPreviewModal
        open={fixTarget !== null}
        targets={fixTarget ?? []}
        onClose={() => setFixTarget(null)}
        onApplied={handleFixApplied}
      />
    </>
  );
}
