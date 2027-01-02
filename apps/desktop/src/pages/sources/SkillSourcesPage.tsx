import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button, EmptyState, ErrorNotice, Input, StatusChip } from "@harness-kit/ui";
import { isWritableStore, sameSource, skillNews, skillSourceFrom } from "@harness-kit/core";
import type { SourceSkill, SurfaceId } from "@harness-kit/core";
import { useRegisterCommands } from "../../lib/commands";
import { errorDetails } from "../../lib/error-details";
import {
  addSource,
  cancelDownload,
  checkSource,
  loadSources,
  markSeen,
  removeSource,
  sourceKey,
  sourceTitle,
  type SourceId,
  type SourceView,
} from "../../lib/skill-sources";
import { surfaceLabel } from "../../lib/surface-labels";
import { loadMachineInventory } from "../machine/machine-data";
import { SkillPanel, type PanelItem } from "./SkillPanel";

/** Tools found on this machine that Harness Kit can write a user skill for. */
async function skillTargets(): Promise<SurfaceId[]> {
  const { inventory, registry } = await loadMachineInventory(null);
  const writable = new Set(
    registry
      .filter((surface) => surface.stores.some((store) => store.kind === "skill" && store.scope === "user" && isWritableStore(store)))
      .map((surface) => surface.id),
  );
  return inventory.surfaces.filter((surface) => surface.detected && writable.has(surface.id)).map((surface) => surface.id);
}

/** A listing and which of its skills come first. The order holds until the next check, so opening a card moves none. */
interface Shown {
  view: SourceView;
  first: ReadonlySet<string>;
}
const show = (view: SourceView): Shown => ({
  view,
  first: new Set(
    (view.listing?.skills ?? [])
      .filter((skill) => skillNews(view.source, skill) !== null || view.installs.get(skill.path)?.state === "update")
      .map((skill) => skill.path),
  ),
});

const skillKey = (view: SourceView, skill: SourceSkill) => `${sourceKey(view.source)}\n${skill.path}`;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
/** Skills in the list before a search field helps. */
const SEARCH_FROM = 9;

const INSTALL_LABEL = { installed: "Installed", update: "Update available", edited: "Your copy differs" } as const;

export default function SkillSourcesPage() {
  const [shown, setShown] = useState<Shown[] | null>(null);
  const [targets, setTargets] = useState<SurfaceId[] | null>(null);
  const [address, setAddress] = useState("");
  const [branch, setBranch] = useState("");
  const [query, setQuery] = useState("");
  /** What is running, for the button that started it. One thing at a time. */
  const [busy, setBusy] = useState<"add" | "check" | "remove" | null>(null);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  /** The skills in the panel. Choosing several keeps the panel's tools while the choice changes. */
  const [panel, setPanel] = useState<{ mode: "one" | "several" | "update"; keys: readonly string[] } | null>(null);
  const selecting = panel?.mode === "several";

  const load = useCallback(() => {
    setFailure(null);
    loadSources().then(
      (views) => setShown(views.map(show)),
      (error: unknown) => setFailure({ title: "Couldn't read your skill sources", details: errorDetails(error) }),
    );
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    let cancelled = false;
    skillTargets()
      .catch((): SurfaceId[] => [])
      .then((found) => !cancelled && setTargets(found));
    return () => {
      cancelled = true;
    };
  }, []);

  /** The download that is running, and whether the user stopped it. */
  const running = useRef<SourceId | null>(null);
  const stopped = useRef(false);
  const cancel = () => {
    stopped.current = true;
    if (running.current) void cancelDownload(running.current);
  };
  // Leaving the page stops the download; nobody is left to show it to.
  useEffect(() => cancel, []);

  const change = (id: SourceId, next: (entry: Shown) => Shown) =>
    setShown((current) => (current ?? []).map((entry) => (sameSource(entry.view.source, id) ? next(entry) : entry)));

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || address.trim() === "") return;
    setBusy("add");
    stopped.current = false;
    setAddFailure(null);
    try {
      const id = skillSourceFrom(address, branch);
      running.current = id;
      const view = await addSource(id);
      setShown((current) => [...(current ?? []), show(view)]);
      setAddress("");
      setBranch("");
    } catch (error) {
      if (!stopped.current) setAddFailure(errorDetails(error));
    } finally {
      running.current = null;
      setBusy(null);
    }
  };

  const check = async () => {
    setBusy("check");
    stopped.current = false;
    setFailures(new Map());
    for (const { view } of shown ?? []) {
      running.current = view.source;
      try {
        const next = show(await checkSource(view.source));
        change(view.source, () => next);
      } catch (error) {
        if (!stopped.current) setFailures((current) => new Map(current).set(sourceKey(view.source), errorDetails(error)));
      }
      if (stopped.current) break;
    }
    running.current = null;
    setBusy(null);
  };

  const seen = async (view: SourceView, skills: readonly SourceSkill[]) => {
    if (!view.listing || skills.length === 0) return;
    try {
      const source = await markSeen(view.source, view.listing, skills.map((skill) => skill.path));
      change(source, (entry) => ({ ...entry, view: { ...entry.view, source } }));
    } catch (error) {
      setFailure({ title: "Couldn't save what you have seen", details: errorDetails(error) });
    }
  };

  const press = (view: SourceView, skill: SourceSkill) => {
    const key = skillKey(view, skill);
    if (selecting) {
      const keys = panel.keys.includes(key) ? panel.keys.filter((other) => other !== key) : [...panel.keys, key];
      setPanel({ mode: "several", keys });
    } else {
      setPanel({ mode: "one", keys: [key] });
      if (skillNews(view.source, skill) !== null) void seen(view, [skill]);
    }
  };

  const remove = async (id: SourceId) => {
    setBusy("remove");
    try {
      await removeSource(id);
      setShown((current) => (current ?? []).filter((entry) => !sameSource(entry.view.source, id)));
    } catch (error) {
      setFailure({ title: "Couldn't remove this source", details: errorDetails(error) });
    } finally {
      setBusy(null);
    }
  };

  const close = useCallback(() => setPanel(null), []);
  const all = useMemo(
    () =>
      (shown ?? []).flatMap(({ view }) =>
        (view.listing?.skills ?? []).map((skill) => ({ key: skillKey(view, skill), view, skill })),
      ),
    [shown],
  );
  // The panel plans again when this array changes, so it changes only with what the panel is about.
  const wanted = panel?.keys.flatMap((key) => all.find((item) => item.key === key) ?? []) ?? [];
  const about = JSON.stringify(wanted.map(({ key, view, skill }) => [key, view.listing!.commit, skill.tree]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo<PanelItem[]>(() => wanted.map((item) => ({ ...item, key: `${item.key}\n${item.view.listing!.commit}` })), [about]);

  const updates = all.filter(({ view, skill }) => view.installs.get(skill.path)?.state === "update" && skill.name !== null);
  const news = all.map(({ view, skill }) => skillNews(view.source, skill));
  const counts = [
    news.includes("new") && plural(news.filter((kind) => kind === "new").length, "new skill"),
    news.includes("changed") && plural(news.filter((kind) => kind === "changed").length, "changed skill"),
    updates.length > 0 && plural(updates.length, "update"),
  ].filter(Boolean);

  const needle = query.trim().toLowerCase();
  const matches = (skill: SourceSkill) =>
    needle === "" || [skill.name ?? "", skill.path, skill.description].some((text) => text.toLowerCase().includes(needle));
  const found = all.filter(({ skill }) => matches(skill)).length;
  const any = shown !== null && shown.length > 0;

  useRegisterCommands(
    [
      { id: "sources.check", title: "Check for new skills", group: "Skill sources", keywords: ["update", "git", "repository"], disabled: !any || busy !== null, run: () => void check() },
      { id: "sources.select", title: "Install several skills", group: "Skill sources", keywords: ["select", "bulk"], disabled: all.length === 0, run: () => setPanel({ mode: "several", keys: [] }) },
    ],
    [any, busy, all],
  );

  return (
    <div className="hk-page" data-drawer-open={items.length > 0 ? "" : undefined}>
      <div className="hk-page-head">
        <div>
          <h1 className="hk-page-title">Skill sources</h1>
          <p className="hk-page-subtitle">Take skills from Git repositories, and see what is new in them.</p>
        </div>
        {any && (
          <div style={{ display: "flex", gap: 6 }}>
            {all.length > 1 && (
              <Button variant="ghost" aria-pressed={selecting} onClick={() => setPanel(selecting ? null : { mode: "several", keys: [] })}>
                {selecting ? "Stop selecting" : "Select several"}
              </Button>
            )}
            <Button variant="ghost" onClick={() => void check()} disabled={busy !== null}>
              {busy === "check" ? "Checking…" : "Check for new skills"}
            </Button>
            {busy === "check" && <Button variant="ghost" onClick={cancel}>Cancel</Button>}
          </div>
        )}
      </div>

      <form className="hk-source-add" onSubmit={(event) => void add(event)}>
        <Input
          label="Repository"
          placeholder="https://github.com/owner/repo"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setAddFailure(null);
          }}
          disabled={busy === "add" || shown === null}
          error={addFailure !== null}
          helperText={addFailure ?? "An https:// address, or owner/repo for GitHub. Files are only read, never run."}
          autoComplete="off"
          spellCheck={false}
        />
        <div className="hk-source-branch">
          <Input
            label="Branch or tag"
            placeholder="Default"
            value={branch}
            onChange={(event) => {
              setBranch(event.target.value);
              setAddFailure(null);
            }}
            disabled={busy === "add" || shown === null}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        {busy === "add" ? (
          <Button type="button" variant="ghost" onClick={cancel}>Cancel</Button>
        ) : (
          <Button type="submit" variant="primary" disabled={busy !== null || shown === null || address.trim() === ""}>Add</Button>
        )}
      </form>
      {busy === "add" && <p className="hk-scan-note" role="status">Downloading…</p>}

      {failure && (
        <ErrorNotice title={failure.title} details={failure.details} action={shown === null ? { label: "Try again", onClick: load } : undefined} />
      )}

      {any && (
        <div className="hk-source-tools">
          {all.length >= SEARCH_FROM && (
            <Input type="search" aria-label="Search skills" placeholder="Search skills" value={query} onChange={(event) => setQuery(event.target.value)} spellCheck={false} />
          )}
          <p className="hk-scan-note" style={{ margin: 0 }} role="status" data-testid="sources-status">
            {needle !== "" ? `${found} of ${plural(all.length, "skill")}` : selecting ? "Click skills to select them." : counts.join(", ")}
          </p>
          {updates.length > 0 && panel?.mode !== "update" && (
            <Button size="sm" onClick={() => setPanel({ mode: "update", keys: updates.map((item) => item.key) })}>
              {updates.length === 1 ? "Review the update" : `Review ${updates.length} updates`}
            </Button>
          )}
        </div>
      )}

      {shown?.length === 0 && (
        <EmptyState title="No skill sources yet" description="Add a repository to see its skills, read them and install the ones you want." />
      )}

      {shown?.map(({ view, first }) => {
        const { source, listing, installs, gone } = view;
        const key = sourceKey(source);
        const label = sourceTitle(source);
        const unseen = (listing?.skills ?? []).filter((skill) => skillNews(source, skill) !== null);
        const skills = (listing?.skills ?? []).filter(matches);
        if (needle !== "" && skills.length === 0) return null;
        return (
          <section key={key} className="hk-source" aria-label={label}>
            <div className="hk-source-head">
              <h2 className="hk-source-title">{label}</h2>
              <span className="hk-scan-note" style={{ margin: 0 }}>
                {listing ? `${plural(listing.skills.length, "skill")}, at ${listing.commit.slice(0, 7)}, checked ${day(source.checkedAt)}` : "Not downloaded"}
              </span>
              <span style={{ flex: 1 }} />
              {unseen.length > 0 && (
                <Button variant="ghost" size="sm" disabled={busy !== null} aria-label={`Mark all of ${label} as seen`} onClick={() => void seen(view, unseen)}>
                  Mark all as seen
                </Button>
              )}
              <Button variant="ghost" size="sm" disabled={busy !== null} aria-label={`Remove ${label}`} onClick={() => void remove(source)}>
                Remove
              </Button>
            </div>
            {failures.has(key) && <ErrorNotice title="Couldn't check this repository" details={failures.get(key)} />}
            {!listing && !failures.has(key) && <p className="hk-scan-note">Check for new skills to download it again.</p>}
            {listing && listing.skills.length === 0 && <p className="hk-scan-note">It holds no skills any more.</p>}
            {gone.length > 0 && (
              <p className="hk-scan-note" data-testid="gone">
                Installed from here, and no longer in the repository: {gone.join(", ")}.
              </p>
            )}
            <ul className="hk-source-skills">
              {[...skills.filter((skill) => first.has(skill.path)), ...skills.filter((skill) => !first.has(skill.path))].map((skill) => {
                const kind = skillNews(source, skill);
                const install = installs.get(skill.path);
                return (
                  <li key={skill.path}>
                    <button
                      type="button"
                      className="hk-reset-btn hk-source-skill"
                      aria-pressed={panel?.keys.includes(skillKey(view, skill)) ?? false}
                      onClick={() => press(view, skill)}
                    >
                      <span className="hk-source-skill-name">
                        {skill.name ?? skill.path}
                        {kind && <StatusChip variant="success">{kind === "new" ? "New" : "Changed"}</StatusChip>}
                        {install && <StatusChip variant={install.state === "update" ? "warning" : "subtle"}>{INSTALL_LABEL[install.state]}</StatusChip>}
                      </span>
                      <span className="hk-finding-code">{skill.path || "The repository itself"}</span>
                      {skill.description && <span className="hk-source-skill-text">{skill.description}</span>}
                      {install && <span className="hk-scan-note" style={{ margin: 0 }}>In {install.surfaces.map((id) => surfaceLabel(id)).join(", ")}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            {listing && listing.unlisted > 0 && <p className="hk-scan-note">{listing.unlisted} more are not listed: it holds too many.</p>}
          </section>
        );
      })}

      {panel && items.length > 0 && (
        <SkillPanel
          // Another skill starts afresh; adding one to a selection does not.
          key={panel.mode === "one" ? items[0]!.key : panel.mode}
          items={items}
          updating={panel.mode === "update"}
          targets={targets}
          onClose={close}
          onInstalled={(views) => {
            for (const view of views) change(view.source, (entry) => ({ ...entry, view }));
            if (panel.mode !== "one") close();
          }}
        />
      )}
    </div>
  );
}
