import { useEffect, useMemo, useRef, useState } from "react";
import { homeDir } from "@tauri-apps/api/path";
import { Button, DiffViewer, ErrorNotice } from "@harness-kit/ui";
import { planSkillInstall, scanInstalledFolder, scanLabel, skillSourceLabel, unwritableReason } from "@harness-kit/core";
import type { InstalledFolder, SkillInstallItem, SkillInstallPlan, SourceSkill, SurfaceId } from "@harness-kit/core";
import type { SecurityReport } from "@harness-kit/shared";
import { X } from "lucide-react";
import { useToast } from "../../components/ToastProvider";
import { resolveDesktopDefinitions } from "../../lib/definitions";
import { errorDetails } from "../../lib/error-details";
import { TauriFsProvider } from "../../lib/harness-fs";
import { policyRefusal, readSourceSkill, type Refusal } from "../../lib/skill-sources";
import { surfaceLabel } from "../../lib/surface-labels";
import { MAX_FILES, previewFiles, type FilePreview } from "../machine/bulk-copy";
import { applyHomePlan } from "../machine/cell-actions";
import { MAX_TEXT_BYTES, yielder } from "../machine/installed-scan";
import { detectDesktopPlatform } from "../machine/machine-data";
import { Findings } from "../machine/ScanFindings";

/** Text of one file put on the page at once. */
const SHOWN_CHARS = 100_000;

interface Review {
  folder: InstalledFolder;
  report: SecurityReport;
  refusal: Refusal | null;
}

interface Preview {
  plan: SkillInstallPlan;
  files: FilePreview[];
  choice: string;
}

function describe(item: SkillInstallItem): string {
  const keeps = item.keeps ? ` These files only your copy has stay: ${item.keeps.join(", ")}.` : "";
  switch (item.outcome) {
    case "install":
      return `gets this skill.${keeps}`;
    case "shared":
      return "reads the same folder, so it gets it too.";
    case "same":
      return "already has these files.";
    case "differs":
      return `has a different skill with this name. It stays as it is unless you replace it.${keeps}`;
    case "refused":
      return `skipped: ${item.reason}.`;
  }
}

function FileText({ path, text }: { path: string; text: string }) {
  const [open, setOpen] = useState(path === "SKILL.md");
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="hk-finding-code" style={{ cursor: "pointer" }}>
        {path}
      </summary>
      {open && <pre className="hk-source-file">{text.slice(0, SHOWN_CHARS)}</pre>}
      {open && text.length > SHOWN_CHARS && <p className="hk-scan-note">Only the start is shown.</p>}
    </details>
  );
}

/** One skill of a source: its files, what the scan says, and installing it. */
export function SkillPanel({
  url,
  commit,
  skill,
  targets,
  onClose,
}: {
  url: string;
  commit: string;
  skill: SourceSkill;
  /** Tools in use here that can take a skill; null while they are looked up. */
  targets: readonly SurfaceId[] | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const { name, path } = skill;
  const [review, setReview] = useState<Review | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<SurfaceId>>(new Set());
  const [replaceFor, setReplaceFor] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const to = useMemo(() => (targets ?? []).filter((id) => checked.has(id)), [targets, checked]);
  // The yes to replacing holds for the exact tools it was given for.
  const tools = JSON.stringify(to);
  const replace = replaceFor === tools;
  const choice = JSON.stringify([tools, replace, attempt]);
  const current = preview?.choice === choice;

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      const folder = await readSourceSkill(url, commit, path);
      const pause = yielder();
      const report = await scanInstalledFolder(folder, {
        maxTextBytes: MAX_TEXT_BYTES,
        beforeFile: async () => {
          await pause();
          controller.signal.throwIfAborted();
        },
      });
      const refusal = await policyRefusal(url, commit, path, folder);
      if (!controller.signal.aborted) setReview({ folder, report, refusal });
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) setFailure({ title: "Couldn't review this skill", details: errorDetails(error) });
    });
    return () => controller.abort();
  }, [url, commit, path]);

  useEffect(() => {
    if (!review || name === null || to.length === 0) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const home = await homeDir();
      const { surfaces } = await resolveDesktopDefinitions();
      const plan = await planSkillInstall(
        new TauriFsProvider(home),
        { name, folder: review.folder },
        { to, replace },
        { projectRoot: null, homeRoot: home, platform: detectDesktopPlatform() },
        surfaces,
      );
      const files = await previewFiles(plan);
      if (!cancelled) setPreview({ plan, files, choice });
    })().catch((error: unknown) => {
      if (cancelled) return;
      setPreview(null);
      setFailure({ title: "Couldn't plan this install", details: errorDetails(error) });
    });
    return () => {
      cancelled = true;
    };
    // `choice` stands for `to`, `replace` and `attempt`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review, name, choice]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, busy]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  const plan = preview?.plan;
  const critical = review?.report.findings.filter((finding) => finding.severity === "critical").length ?? 0;
  const tooMany = (plan?.changes.length ?? 0) > MAX_FILES;
  const differs = plan?.items.some((item) => item.outcome === "differs") ?? false;
  const edits = (preview?.files ?? []).filter((file) => !file.isNew);
  const leftOut = review?.folder.files.flatMap((file) => {
    const why = unwritableReason(file);
    return why === null ? [] : [{ path: file.path, why }];
  }) ?? [];
  const blocked = review?.refusal ?? (plan?.refused === undefined ? null : { title: "This skill can't be installed", details: plan.refused });
  const ready = current && plan !== undefined && plan.changes.length > 0 && !tooMany && blocked === null && (critical === 0 || accepted);

  const install = async () => {
    if (!ready || !review || name === null) return;
    setBusy(true);
    setFailure(null);
    try {
      // The policy may have changed since the review.
      const refusal = await policyRefusal(url, commit, path, review.folder);
      if (refusal !== null) {
        setReview({ ...review, refusal });
        return;
      }
      const surfaces = plan.items.filter((item) => item.outcome === "install" || item.outcome === "shared").map((item) => item.surface);
      const applied = await applyHomePlan(
        { supported: true, changes: plan.changes, noop: false, carriesSecret: false, loss: null, requiresConfirmation: false },
        { surfaces, resources: [{ kind: "skill", name }] },
      );
      const title = `Installed ${name} for ${surfaces.map((id) => surfaceLabel(id)).join(", ")}`;
      toast(
        applied.ledgerError
          ? { title, message: `Not added to the rollback list (${applied.ledgerError}). The backup is still on disk.`, variant: "warning" }
          : { title, message: "Undo is in Settings › Activity.", variant: "success" },
      );
    } catch (error) {
      // All or nothing: most often a file changed since the preview.
      setFailure({ title: "Nothing was installed", details: errorDetails(error) });
    } finally {
      setBusy(false);
      setAttempt((count) => count + 1);
    }
  };

  return (
    <aside className="hk-bulk-panel" data-testid="source-skill-panel" aria-label={`Skill ${name ?? path}`}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <h2 ref={headingRef} tabIndex={-1} className="hk-bulk-title" style={{ overflowWrap: "anywhere" }}>
            {name ?? path}
          </h2>
          <p className="hk-finding-code">
            {skillSourceLabel(url)}
            {path && ` › ${path}`} at {commit.slice(0, 7)}
          </p>
        </div>
        <button type="button" className="hk-reset-btn hk-bulk-close" onClick={onClose} disabled={busy} aria-label="Close">
          <X size={13} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>

      {skill.description && <p style={{ margin: 0, fontSize: 12, overflowWrap: "anywhere" }}>{skill.description}</p>}

      {!review && !failure && <p className="hk-scan-note" role="status">Reading and scanning its files…</p>}

      {review && (
        <>
          <section aria-label="Security scan" className="hk-scan-group" data-testid="source-scan">
            <p className="hk-scan-note" style={{ marginTop: 0 }}>
              {scanLabel(review.report)}
            </p>
            <p className="hk-scan-note">No findings does not mean it is safe: read a skill before you install it.</p>
            <Findings findings={review.report.findings} />
          </section>

          <section aria-label="Files" className="hk-bulk-preview" style={{ gap: 6 }}>
            <h3 className="hk-drawer-heading" style={{ margin: 0 }}>Files</h3>
            {review.folder.files.map((file) =>
              file.text !== undefined && unwritableReason(file) === null ? <FileText key={file.path} path={file.path} text={file.text} /> : null,
            )}
            {leftOut.length > 0 && (
              <p className="hk-scan-note" data-testid="left-out">
                Not installed: {leftOut.map((file) => `${file.path} (${file.why})`).join(", ")}.
              </p>
            )}
          </section>

          {name === null ? (
            <p className="hk-scan-note">It has no name that works as a folder name, so it can't be installed from here.</p>
          ) : targets === null ? (
            <p className="hk-scan-note" role="status">Looking for your tools…</p>
          ) : targets.length === 0 ? (
            <p className="hk-scan-note">No tool on this machine has a skills folder that Harness Kit can write.</p>
          ) : (
            <fieldset className="hk-bulk-targets" disabled={busy}>
              <legend className="hk-label">Install for</legend>
              {targets.map((id) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={checked.has(id)}
                    onChange={(event) => {
                      const next = new Set(checked);
                      if (event.target.checked) next.add(id);
                      else next.delete(id);
                      setChecked(next);
                      setFailure(null);
                    }}
                  />
                  {surfaceLabel(id)}
                </label>
              ))}
            </fieldset>
          )}

          {plan && (
            <section aria-label="Preview" aria-busy={!current} className="hk-bulk-preview">
              {plan.items.length > 0 && (
                <ul className="hk-bulk-items">
                  {plan.items.map((item) => (
                    <li key={item.surface} className="hk-scan-note" style={{ margin: 0 }} data-outcome={item.outcome}>
                      {surfaceLabel(item.surface)}: {describe(item)}
                    </li>
                  ))}
                </ul>
              )}
              {(differs || replace) && (
                <label className="hk-check-line">
                  <input type="checkbox" checked={replace} disabled={busy} onChange={(event) => setReplaceFor(event.target.checked ? tools : null)} />
                  <span>Replace the skill that is there</span>
                </label>
              )}
              {edits.map((file) => (
                <details key={file.path} open={edits.length <= 3}>
                  <summary className="hk-finding-code" style={{ cursor: "pointer" }}>{file.path} changes</summary>
                  {file.lines === null ? (
                    <p className="hk-scan-note">Too large to show here.</p>
                  ) : file.lines.length === 0 ? (
                    <p className="hk-scan-note">Only hidden values change.</p>
                  ) : (
                    <DiffViewer lines={file.lines} />
                  )}
                </details>
              ))}
              {tooMany && <p className="hk-scan-note">Undo can put back at most {MAX_FILES} files in one step. Choose fewer tools.</p>}
            </section>
          )}

          {blocked !== null && <ErrorNotice title={blocked.title} details={blocked.details} />}
          {critical > 0 && name !== null && blocked === null && (
            <label className="hk-check-line">
              <input type="checkbox" checked={accepted} disabled={busy} onChange={(event) => setAccepted(event.target.checked)} />
              <span>I have read the {critical === 1 ? "critical finding" : `${critical} critical findings`} and want to install it anyway</span>
            </label>
          )}
        </>
      )}

      {failure && <ErrorNotice title={failure.title} details={failure.details} />}

      {review && name !== null && (targets?.length ?? 0) > 0 && (
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <Button variant="primary" size="sm" disabled={!ready || busy} onClick={() => void install()}>
            {busy ? "Installing…" : "Install"}
          </Button>
          {to.length === 0 && <span className="hk-scan-note" style={{ margin: 0 }}>Choose at least one tool.</span>}
        </div>
      )}
    </aside>
  );
}
