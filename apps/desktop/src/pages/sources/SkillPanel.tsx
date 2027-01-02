import { useEffect, useMemo, useRef, useState } from "react";
import { Button, DiffViewer, ErrorNotice } from "@harness-kit/ui";
import { scanInstalledFolder, scanLabel, unwritableReason } from "@harness-kit/core";
import type { InstalledFolder, InstalledFromSource, SkillInstallItem, SkillInstallPlan, SourceSkill, SurfaceId } from "@harness-kit/core";
import type { SecurityReport } from "@harness-kit/shared";
import { X } from "lucide-react";
import { useToast } from "../../components/ToastProvider";
import { errorDetails } from "../../lib/error-details";
import {
  planInstall,
  policyRefusal,
  readSourceSkill,
  recordInstalls,
  sourceKey,
  sourceTitle,
  type Refusal,
  type SourceView,
} from "../../lib/skill-sources";
import { surfaceLabel } from "../../lib/surface-labels";
import { MAX_FILES, previewFiles, type FilePreview } from "../machine/bulk-copy";
import { applyHomePlan } from "../machine/cell-actions";
import { MAX_TEXT_BYTES, yielder } from "../machine/installed-scan";
import { Findings } from "../machine/ScanFindings";

/** Text of one file put on the page at once. */
const SHOWN_CHARS = 100_000;

export interface PanelItem {
  key: string;
  view: SourceView;
  skill: SourceSkill;
}

interface Review {
  folder: InstalledFolder;
  report: SecurityReport;
  refusal: Refusal | null;
}
type Outcome = { review: Review } | { failed: string };

interface Preview {
  plans: ReadonlyMap<string, { plan: SkillInstallPlan; files: FilePreview[] }>;
  choice: string;
}

async function reviewSkill({ view, skill }: PanelItem, signal: AbortSignal): Promise<Review> {
  const commit = view.listing!.commit;
  const folder = await readSourceSkill(view.source, commit, skill.path);
  const pause = yielder();
  const report = await scanInstalledFolder(folder, {
    maxTextBytes: MAX_TEXT_BYTES,
    beforeFile: async () => {
      await pause();
      signal.throwIfAborted();
    },
  });
  return { folder, report, refusal: await policyRefusal(view.source.url, commit, skill.path, folder) };
}

function describe(item: SkillInstallItem, updating: boolean): string {
  const removes = item.removes && item.outcome === "install" ? ` Removes ${item.removes.join(", ")}, which the skill no longer has.` : "";
  const keeps = item.keeps ? ` These files only your copy has stay: ${item.keeps.join(", ")}.` : "";
  switch (item.outcome) {
    case "install":
      return `gets ${updating ? "the new version" : "this skill"}.${removes}${keeps}`;
    case "shared":
      return "reads the same folder, so it gets it too.";
    case "same":
      return "already has these files.";
    case "differs":
      return `has other content under this name. It stays as it is unless you replace it.${keeps}`;
    case "refused":
      return `skipped: ${item.reason}.`;
  }
}

function FileText({ path, text, opened }: { path: string; text: string; opened: boolean }) {
  const [open, setOpen] = useState(opened);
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

function SkillFiles({ folder, opened }: { folder: InstalledFolder; opened: boolean }) {
  const leftOut = folder.files.flatMap((file) => {
    const why = unwritableReason(file);
    return why === null ? [] : [`${file.path} (${why})`];
  });
  return (
    <>
      {folder.files.map((file) =>
        file.text !== undefined && unwritableReason(file) === null ? (
          <FileText key={file.path} path={file.path} text={file.text} opened={opened && file.path === "SKILL.md"} />
        ) : null,
      )}
      {leftOut.length > 0 && (
        <p className="hk-scan-note" data-testid="left-out">
          Not installed: {leftOut.join(", ")}.
        </p>
      )}
    </>
  );
}

/** Skills of any source: their files, what the scan says, and installing or updating them as one change. */
export function SkillPanel({
  items,
  updating,
  targets,
  onClose,
  onInstalled,
}: {
  /** Keep the same array while the choice is the same. */
  items: readonly PanelItem[];
  /** Bring installed copies up to date instead of choosing tools. */
  updating: boolean;
  /** Tools in use here that can take a skill; null while they are looked up. */
  targets: readonly SurfaceId[] | null;
  onClose: () => void;
  onInstalled: (views: SourceView[]) => void;
}) {
  const toast = useToast();
  const single = items.length === 1 ? items[0]! : null;
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map());
  // A skill opened again starts from the tools that have it.
  const [checked, setChecked] = useState<ReadonlySet<SurfaceId>>(
    () => new Set(single ? single.view.installs.get(single.skill.path)?.surfaces : []),
  );
  const [replaceFor, setReplaceFor] = useState<string | null>(null);
  const [acceptedFor, setAcceptedFor] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const reviewed = useRef(outcomes);
  reviewed.current = outcomes;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      for (const item of items) {
        if (reviewed.current.has(item.key)) continue;
        const outcome = await reviewSkill(item, controller.signal).then(
          (review): Outcome => ({ review }),
          (error: unknown): Outcome => ({ failed: errorDetails(error) }),
        );
        if (controller.signal.aborted) return;
        setOutcomes((current) => new Map(current).set(item.key, outcome));
      }
    })();
    return () => controller.abort();
  }, [items]);

  const reviewOf = (item: PanelItem) => {
    const outcome = outcomes.get(item.key);
    return outcome && "review" in outcome ? outcome.review : null;
  };
  const pending = items.filter((item) => !outcomes.has(item.key)).length;

  /** Why an item is left out of the install, or null. */
  const problem = (item: PanelItem): Refusal | null => {
    const outcome = outcomes.get(item.key);
    if (outcome && "failed" in outcome) return { title: "Couldn't review this skill", details: outcome.failed };
    const { name } = item.skill;
    if (name === null) return { title: "This skill can't be installed", details: "It has no name that works as a folder name." };
    // Some disks ignore letter case, so names that differ only in case are one folder.
    if (items.some((other) => other !== item && other.skill.name?.toLowerCase() === name.toLowerCase())) {
      return { title: "Two of the chosen skills have this name", details: "Choose one of them." };
    }
    const refused = preview?.plans.get(item.key)?.plan.refused;
    return outcome?.review.refusal ?? (refused === undefined ? null : { title: "This skill can't be installed", details: refused });
  };

  const chosen = useMemo(() => (targets ?? []).filter((id) => checked.has(id)), [targets, checked]);
  const toFor = (item: PanelItem): readonly SurfaceId[] => (updating ? (item.view.installs.get(item.skill.path)?.behind ?? []) : chosen);
  // A yes holds for the exact skills and tools it was given for.
  const subject = JSON.stringify(items.map((item) => [item.key, toFor(item)]));
  const replace = updating || replaceFor === subject;
  const choice = JSON.stringify([subject, replace, attempt]);
  const current = preview?.choice === choice;

  useEffect(() => {
    if (pending > 0 || items.every((item) => toFor(item).length === 0)) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const plans = new Map<string, { plan: SkillInstallPlan; files: FilePreview[] }>();
      for (const item of items) {
        const review = reviewOf(item);
        const { name } = item.skill;
        if (!review || name === null) continue;
        const plan = await planInstall(item.view.source, name, review.folder, toFor(item), replace);
        plans.set(item.key, { plan, files: await previewFiles(plan) });
      }
      if (!cancelled) setPreview({ plans, choice });
    })().catch((error: unknown) => {
      if (cancelled) return;
      setPreview(null);
      setFailure({ title: "Couldn't plan this install", details: errorDetails(error) });
    });
    return () => {
      cancelled = true;
    };
    // `choice` stands for the items, their tools, `replace` and `attempt`; reviews only ever arrive, which `pending` counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice, pending]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, busy]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  const included = items.filter((item) => problem(item) === null);
  const writing = included.filter((item) => (preview?.plans.get(item.key)?.plan.changes.length ?? 0) > 0);
  const changes = writing.flatMap((item) => preview!.plans.get(item.key)!.plan.changes);
  const critical = included.reduce((sum, item) => sum + (reviewOf(item)?.report.findings.filter((f) => f.severity === "critical").length ?? 0), 0);
  const accepted = acceptedFor === subject;
  const tooMany = changes.length > MAX_FILES;
  const differs = included.some((item) => preview?.plans.get(item.key)?.plan.items.some(({ outcome }) => outcome === "differs"));
  const ready = current && pending === 0 && changes.length > 0 && !tooMany && (critical === 0 || accepted);
  const verb = updating ? "Update" : "Install";

  const install = async () => {
    if (!ready) return;
    setBusy(true);
    setFailure(null);
    try {
      // The policy may have changed since the review.
      for (const item of writing) {
        const review = reviewOf(item)!;
        const refusal = await policyRefusal(item.view.source.url, item.view.listing!.commit, item.skill.path, review.folder);
        if (refusal) {
          setOutcomes((all) => new Map(all).set(item.key, { review: { ...review, refusal } }));
          return;
        }
      }
      const has = (item: PanelItem) =>
        preview.plans
          .get(item.key)!
          .plan.items.filter(({ outcome }) => outcome === "install" || outcome === "shared" || outcome === "same")
          .map(({ surface }) => surface);
      const names = writing.map((item) => item.skill.name!);
      const applied = await applyHomePlan(
        { supported: true, changes, noop: false, carriesSecret: false, loss: null, requiresConfirmation: false },
        { surfaces: [...new Set(writing.flatMap(has))], resources: names.map((name) => ({ kind: "skill", name })) },
      );

      const bySource = new Map<string, PanelItem[]>();
      for (const item of writing) {
        const key = sourceKey(item.view.source);
        bySource.set(key, [...(bySource.get(key) ?? []), item]);
      }
      const views: SourceView[] = [];
      let unrecorded: string | undefined;
      for (const group of bySource.values()) {
        const { source, listing } = group[0]!.view;
        const installs = group.flatMap((item) => {
          const files = reviewOf(item)!.folder.files.filter((file) => unwritableReason(file) === null).map((file) => file.path);
          return has(item).map((surface): InstalledFromSource => ({ path: item.skill.path, tree: item.skill.tree, name: item.skill.name!, surface, files }));
        });
        try {
          views.push(await recordInstalls(source, listing!, installs));
        } catch (error) {
          unrecorded = errorDetails(error);
        }
      }
      onInstalled(views);

      const title = `${updating ? "Updated" : "Installed"} ${names.length === 1 ? names[0] : `${names.length} skills`}`;
      toast(
        applied.ledgerError
          ? { title, message: `Not added to the rollback list (${applied.ledgerError}). The backup is still on disk.`, variant: "warning" }
          : unrecorded !== undefined
            ? { title, message: `Updates won't be shown for it, because it could not be put on record (${unrecorded}).`, variant: "warning" }
            : { title, message: "Undo is in Settings › Activity, as one change.", variant: "success" },
      );
    } catch (error) {
      // All or nothing: most often a file changed since the preview.
      setFailure({ title: updating ? "Nothing was updated" : "Nothing was installed", details: errorDetails(error) });
    } finally {
      setBusy(false);
      setAttempt((count) => count + 1);
    }
  };

  const title = single ? (single.skill.name ?? single.skill.path) : `${updating ? "Update" : "Install"} ${items.length} skills`;

  const body = (item: PanelItem) => {
    const review = reviewOf(item);
    const why = problem(item);
    const planned = preview?.plans.get(item.key);
    const edits = (planned?.files ?? []).filter((file) => !file.isNew);
    const plan = (
      <>
        {planned?.plan.items.map((entry) => (
          <p key={entry.surface} className="hk-scan-note" data-outcome={entry.outcome}>
            {surfaceLabel(entry.surface)}: {describe(entry, updating)}
          </p>
        ))}
        {edits.map((file) => (
          <details key={file.path} open={single !== null && edits.length <= 4}>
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
      </>
    );
    return (
      <>
        {!outcomes.has(item.key) && <p className="hk-scan-note" role="status">Reading and scanning its files…</p>}
        {review && (
          <section aria-label="Security scan" className={single ? "hk-scan-group" : undefined} data-testid="source-scan">
            <p className="hk-scan-note" style={{ marginTop: 0 }}>{scanLabel(review.report)}</p>
            <Findings findings={review.report.findings} />
          </section>
        )}
        {/* For an update, what changes is what there is to read. */}
        {updating && plan}
        {review &&
          (single && !updating ? (
            <section aria-label="Files" className="hk-bulk-preview" style={{ gap: 6 }}>
              <h3 className="hk-drawer-heading" style={{ margin: 0 }}>Files</h3>
              <SkillFiles folder={review.folder} opened />
            </section>
          ) : (
            <details>
              <summary className="hk-scan-more">{review.folder.files.length === 1 ? "1 file" : `${review.folder.files.length} files`}</summary>
              <SkillFiles folder={review.folder} opened={false} />
            </details>
          ))}
        {!updating && plan}
        {why && <ErrorNotice title={why.title} details={why.details} />}
      </>
    );
  };

  return (
    <aside className="hk-bulk-panel" data-testid="source-skill-panel" aria-label={single ? `Skill ${title}` : title}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <h2 ref={headingRef} tabIndex={-1} className="hk-bulk-title" style={{ overflowWrap: "anywhere" }}>
            {title}
          </h2>
          {single && (
            <p className="hk-finding-code">
              {sourceTitle(single.view.source)}
              {single.skill.path && ` › ${single.skill.path}`} at {single.view.listing!.commit.slice(0, 7)}
            </p>
          )}
        </div>
        <button type="button" className="hk-reset-btn hk-bulk-close" onClick={onClose} disabled={busy} aria-label="Close">
          <X size={13} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>

      {single?.skill.description && <p style={{ margin: 0, fontSize: 12, overflowWrap: "anywhere" }}>{single.skill.description}</p>}
      <p className="hk-scan-note" style={{ margin: 0 }}>No findings does not mean a skill is safe: read it before you install it.</p>

      {single ? (
        <div className="hk-bulk-preview" aria-busy={preview !== null && !current}>{body(single)}</div>
      ) : (
        <ul className="hk-bulk-items" aria-busy={preview !== null && !current}>
          {items.map((item) => (
            <li key={item.key} className="hk-scan-group">
              <div style={{ fontSize: 12, fontWeight: 600, overflowWrap: "anywhere" }}>{item.skill.name ?? item.skill.path}</div>
              <div className="hk-finding-code">{sourceTitle(item.view.source)}</div>
              {body(item)}
            </li>
          ))}
        </ul>
      )}

      {updating ? null : targets === null ? (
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

      {!updating && (differs || replace) && (
        <label className="hk-check-line">
          <input type="checkbox" checked={replace} disabled={busy} onChange={(event) => setReplaceFor(event.target.checked ? subject : null)} />
          <span>Replace what is there</span>
        </label>
      )}
      {critical > 0 && (
        <label className="hk-check-line">
          <input type="checkbox" checked={accepted} disabled={busy} onChange={(event) => setAcceptedFor(event.target.checked ? subject : null)} />
          <span>
            I have read the {critical === 1 ? "critical finding" : `${critical} critical findings`} and want to {verb.toLowerCase()} anyway
          </span>
        </label>
      )}
      {tooMany && <p className="hk-scan-note">Undo can put back at most {MAX_FILES} files in one step. Choose fewer skills or tools.</p>}
      {failure && <ErrorNotice title={failure.title} details={failure.details} />}

      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Button variant="primary" size="sm" disabled={!ready || busy} onClick={() => void install()}>
          {busy ? (updating ? "Updating…" : "Installing…") : single || writing.length === 0 ? verb : `${verb} ${writing.length} ${writing.length === 1 ? "skill" : "skills"}`}
        </Button>
        {!updating && chosen.length === 0 && (targets?.length ?? 0) > 0 && (
          <span className="hk-scan-note" style={{ margin: 0 }}>Choose at least one tool.</span>
        )}
        {pending > 0 && !single && <span className="hk-scan-note" style={{ margin: 0 }} role="status">Scanning, {items.length - pending} of {items.length}</span>}
      </div>
    </aside>
  );
}
