import { useEffect, useRef, useState } from "react";
import { Button, DiffViewer, ErrorNotice } from "@harness-kit/ui";
import { updateCommand } from "@harness-kit/core";
import type { SkillUpdate, SkillVersion } from "@harness-kit/core";
import { useToast } from "../../components/ToastProvider";
import { errorDetails } from "../../lib/error-details";
import { surfaceLabel } from "../../lib/surface-labels";
import { compareCopy, type CopyCheck, type FileDiff, type SkillCopy } from "./skill-updates";
import type { SkillUpdatesState } from "./useSkillUpdates";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
const versionName = (version: SkillVersion) => `${day(version.indexedAt)} (${version.commit.slice(0, 7)})`;

/** One line above the grid once a check was asked for. */
export function UpdatesStatus({ updates, onOpen }: { updates: SkillUpdatesState; onOpen: (row: string) => void }) {
  const { copies, checks, checked, checking, available } = updates;
  if (!checked || !copies) return null;
  const failed = [...checks.values()].filter((check) => "failed" in check).length;
  const rows = [...new Map(available.map((copy) => [copy.row, copy.skill.name]))];
  return (
    <p className="hk-machine-filter-status" role="status" data-testid="updates-status" style={{ margin: 0, flexWrap: "wrap", gap: 4 }}>
      {copies.length === 0
        ? "No skill here has its source on record, so there is nothing to check. Skills added with harness-kit add or npx skills do."
        : checking
          ? `Checking skills for updates: ${checks.size} of ${copies.length}`
          : rows.length === 0
            ? `No updates for the ${copies.length} ${copies.length === 1 ? "skill" : "skills"} with a source on record.`
            : "Updates available: "}
      {!checking &&
        rows.map(([row, name], index) => (
          <span key={row}>
            {index > 0 && ", "}
            <button type="button" className="hk-reset-btn hk-row-link" onClick={() => onOpen(row)}>
              {name}
            </button>
          </span>
        ))}
      {!checking && failed > 0 && ` ${failed} could not be checked.`}
    </p>
  );
}

function stateText(update: SkillUpdate, pinned: boolean): string {
  const { state, latest, installed, edited } = update;
  if (state === "unlisted" || !latest) return "Its source is not in the Harness Kit marketplace, so updates can't be checked.";
  const own = edited ? " Your copy has been edited since." : "";
  if (latest.blocked) return `The newest version, ${versionName(latest)}, is blocked by the marketplace. Don't update.`;
  if (state === "current") return `Up to date: ${versionName(latest)}.${own}`;
  if (state === "different") return `Your copy matches no version on record: it was edited, or is older. Newest: ${versionName(latest)}.`;
  const from = `Installed: ${versionName(installed!)}. Newest: ${versionName(latest)}.${own}`;
  return pinned ? `Pinned. ${from}` : from;
}

const CHANGE_LABEL: Record<FileDiff["change"], string> = { added: "new file", removed: "removed", changed: "changed" };

function Comparison({ files }: { files: FileDiff[] }) {
  if (files.length === 0) return <p className="hk-scan-note">No differences: your copy is this version.</p>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 8, marginTop: 8 }} data-testid="skill-diff">
      {files.map((file) => (
        <details key={file.path} open={files.length <= 3}>
          <summary className="hk-finding-code" style={{ cursor: "pointer" }}>
            {file.path} ({CHANGE_LABEL[file.change]})
          </summary>
          {file.lines ? <DiffViewer lines={file.lines} /> : <p className="hk-scan-note">Too large to show here, or not text.</p>}
        </details>
      ))}
    </div>
  );
}

function CopyUpdate({
  copy,
  check,
  pinned,
  onPin,
}: {
  copy: SkillCopy;
  check: CopyCheck | undefined;
  pinned: boolean;
  onPin: (pinned: boolean) => Promise<void>;
}) {
  const update = check && "update" in check ? check.update : undefined;
  const [chosen, setChosen] = useState<string | null>(null);
  const [files, setFiles] = useState<FileDiff[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const toast = useToast();
  // The `skills` CLI installs only the newest version, so an older one has no command.
  const versions = (copy.skill.from === "harness" ? update?.versions : update?.versions.slice(0, 1))?.filter((v) => !v.blocked) ?? [];
  const version = versions.find((v) => v.digest === chosen) ?? versions[0];
  const shown = useRef(version?.digest);
  shown.current = version?.digest;

  useEffect(() => {
    setFiles(null);
    setFailure(null);
  }, [version?.digest, check]);

  const attempt = async (title: string, run: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try {
      await run();
    } catch (error) {
      setFailure({ title, details: errorDetails(error) });
    } finally {
      setBusy(false);
    }
  };
  // harness-kit add refuses to write through a link.
  const noCommand = copy.linked === true && copy.skill.from === "harness";
  const command = version && !noCommand && updateCommand(copy.skill, version.digest, copy.scope);

  return (
    <div className="hk-scan-group">
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-base)" }}>
        {copy.surfaces.map((id) => surfaceLabel(id)).join(", ")}
      </div>
      <div className="hk-finding-code">{copy.dir}</div>
      <p className="hk-scan-note">
        From {copy.skill.itemId.slice(3)}
        {noCommand && ". This folder is a link, so update the folder it leads to."}
      </p>
      {check && <p className="hk-scan-note">{"failed" in check ? `Not checked. ${check.failed}` : stateText(check.update, pinned)}</p>}
      {version && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
          {versions.length > 1 && (
            <select
              aria-label="Version"
              className="hk-select"
              style={{ maxWidth: "100%" }}
              value={version.digest}
              onChange={(event) => setChosen(event.target.value)}
            >
              {versions.map((v) => (
                <option key={v.digest} value={v.digest}>
                  {versionName(v)}
                  {v.digest === update?.latest?.digest ? ", newest" : ""}
                  {v.digest === update?.installed?.digest ? ", installed" : ""}
                </option>
              ))}
            </select>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              void attempt("Couldn't compare this version", async () => {
                const result = await compareCopy(copy, version.digest);
                if (shown.current === version.digest) setFiles(result);
              })
            }
          >
            {busy ? "Working…" : "Show changes"}
          </Button>
          {command && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void attempt("Couldn't copy the command", async () => {
                  await navigator.clipboard.writeText(command);
                  toast({
                    title: "Command copied",
                    message: copy.scope === "project" ? "Run it in the project's folder, then rescan." : "Run it in a terminal, then rescan.",
                    variant: "success",
                  });
                })
              }
            >
              Copy command for this version
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-pressed={pinned}
            onClick={() => void attempt("Couldn't change the pin", () => onPin(!pinned))}
          >
            {pinned ? "Unpin" : "Pin installed version"}
          </Button>
        </div>
      )}
      {files && <Comparison files={files} />}
      {failure && <ErrorNotice title={failure.title} details={failure.details} />}
    </div>
  );
}

/** The drawer's "Updates" section: each copy with a source on record, its versions and the diff. */
export function UpdatesSection({ row, updates }: { row: string; updates: SkillUpdatesState }) {
  const copies = (updates.copies ?? []).filter((copy) => copy.row === row);
  if (copies.length === 0) return null;
  return (
    <section style={{ padding: "0 18px 14px" }} data-testid="machine-updates" aria-label="Updates">
      <h3 className="hk-drawer-heading">Updates</h3>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 6 }}>
        {copies.map((copy) => (
          <CopyUpdate
            key={copy.dir}
            copy={copy}
            check={updates.checks.get(copy.dir)}
            pinned={updates.isPinned(copy)}
            onPin={(pinned) => updates.setPinned(copy, pinned)}
          />
        ))}
      </div>
      {!updates.checked && (
        <Button variant="ghost" size="sm" style={{ marginTop: 8 }} onClick={updates.check}>
          Check for updates
        </Button>
      )}
    </section>
  );
}
