import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, EmptyState, ErrorNotice, Input, StatusChip } from "@harness-kit/ui";
import { isNewSkill, isWritableStore, skillSourceLabel } from "@harness-kit/core";
import type { SourceSkill, SurfaceId } from "@harness-kit/core";
import { errorDetails } from "../../lib/error-details";
import { addSource, checkSource, loadSources, markSeen, removeSource, type SourceView } from "../../lib/skill-sources";
import { loadMachineInventory } from "../machine/machine-data";
import { SkillPanel } from "./SkillPanel";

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

const newSkills = ({ source, listing }: SourceView) => (listing?.skills ?? []).filter((skill) => isNewSkill(source, skill.path));

export default function SkillSourcesPage() {
  const [views, setViews] = useState<SourceView[] | null>(null);
  const [targets, setTargets] = useState<SurfaceId[] | null>(null);
  const [address, setAddress] = useState("");
  /** What is running, for the button that started it. One thing at a time. */
  const [busy, setBusy] = useState<"add" | "check" | "other" | null>(null);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const [selected, setSelected] = useState<{ url: string; path: string } | null>(null);

  const load = useCallback(() => {
    setFailure(null);
    loadSources().then(setViews, (error: unknown) =>
      setFailure({ title: "Couldn't read your skill sources", details: errorDetails(error) }),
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

  const put = (view: SourceView) =>
    setViews((current) => (current ?? []).map((entry) => (entry.source.url === view.source.url ? view : entry)));

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || address.trim() === "") return;
    setBusy("add");
    setAddFailure(null);
    try {
      const view = await addSource(address);
      setViews((current) => [...(current ?? []), view]);
      setAddress("");
    } catch (error) {
      setAddFailure(errorDetails(error));
    } finally {
      setBusy(null);
    }
  };

  const check = async () => {
    setBusy("check");
    setFailures(new Map());
    for (const { source } of views ?? []) {
      try {
        put(await checkSource(source.url));
      } catch (error) {
        setFailures((current) => new Map(current).set(source.url, errorDetails(error)));
      }
    }
    setBusy(null);
  };

  const seen = async (view: SourceView, skills: readonly SourceSkill[]) => {
    if (!view.listing) return;
    try {
      const { listing } = view;
      const source = await markSeen(view.source.url, listing, skills.map((skill) => skill.path));
      // A check that landed meanwhile has the newer listing; keep that one.
      setViews((current) => (current ?? []).map((entry) => (entry.source.url === source.url ? { ...entry, source } : entry)));
    } catch (error) {
      setFailure({ title: "Couldn't save what you have seen", details: errorDetails(error) });
    }
  };

  const open = (view: SourceView, skill: SourceSkill) => {
    setSelected({ url: view.source.url, path: skill.path });
    if (isNewSkill(view.source, skill.path)) void seen(view, [skill]);
  };

  const remove = async (url: string) => {
    setBusy("other");
    try {
      await removeSource(url);
      setViews((current) => (current ?? []).filter((entry) => entry.source.url !== url));
    } catch (error) {
      setFailure({ title: "Couldn't remove this source", details: errorDetails(error) });
    } finally {
      setBusy(null);
    }
  };

  const close = useCallback(() => setSelected(null), []);
  const view = selected && views?.find((entry) => entry.source.url === selected.url);
  const skill = view?.listing?.skills.find((entry) => entry.path === selected?.path);
  const fresh = (views ?? []).reduce((count, entry) => count + newSkills(entry).length, 0);

  return (
    <div className="hk-page" data-drawer-open={skill ? "" : undefined}>
      <div className="hk-page-head">
        <div>
          <h1 className="hk-page-title">Skill sources</h1>
          <p className="hk-page-subtitle">Take skills from Git repositories, and see what is new in them.</p>
        </div>
        {views !== null && views.length > 0 && (
          <Button variant="ghost" onClick={() => void check()} disabled={busy !== null}>
            {busy === "check" ? "Checking…" : "Check for new skills"}
          </Button>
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
          disabled={busy === "add" || views === null}
          error={addFailure !== null}
          helperText={addFailure ?? "An https:// address, or owner/repo for GitHub. Its files are downloaded to be read. Nothing in it is run."}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" variant="primary" disabled={busy !== null || views === null || address.trim() === ""}>
          {busy === "add" ? "Downloading…" : "Add"}
        </Button>
      </form>

      {failure && (
        <ErrorNotice
          title={failure.title}
          details={failure.details}
          action={views === null ? { label: "Try again", onClick: load } : undefined}
        />
      )}
      {views !== null && (
        <p className="hk-scan-note" role="status" data-testid="sources-status" style={{ marginTop: 14 }}>
          {fresh > 0 ? `${fresh} new ${fresh === 1 ? "skill" : "skills"}` : ""}
        </p>
      )}

      {views?.length === 0 && (
        <EmptyState
          title="No skill sources yet"
          description="Add a repository to see its skills, read them and install the ones you want."
        />
      )}

      {views?.map((entry) => {
        const { source, listing } = entry;
        const label = skillSourceLabel(source.url);
        const added = newSkills(entry);
        return (
          <section key={source.url} className="hk-source" aria-label={label}>
            <div className="hk-source-head">
              <h2 className="hk-source-title">{label}</h2>
              <span className="hk-scan-note" style={{ margin: 0 }}>
                {listing ? `${listing.skills.length} ${listing.skills.length === 1 ? "skill" : "skills"}, at ${listing.commit.slice(0, 7)}` : "Not downloaded"}
              </span>
              <span style={{ flex: 1 }} />
              {added.length > 0 && (
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void seen(entry, added)}>
                  Mark all as seen
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                aria-label={`Remove ${label}`}
                onClick={() => void remove(source.url)}
              >
                Remove
              </Button>
            </div>
            {failures.has(source.url) && <ErrorNotice title="Couldn't check this repository" details={failures.get(source.url)} />}
            {!listing && !failures.has(source.url) && <p className="hk-scan-note">Check for new skills to download it again.</p>}
            {listing && listing.skills.length === 0 && <p className="hk-scan-note">It holds no skills any more.</p>}
            {listing && (
              <ul className="hk-source-skills">
                {/* New ones first. */}
                {[...added, ...listing.skills.filter((item) => !added.includes(item))].map((item) => (
                  <li key={item.path}>
                    <button
                      type="button"
                      className="hk-reset-btn hk-source-skill"
                      aria-pressed={selected?.url === source.url && selected.path === item.path}
                      onClick={() => open(entry, item)}
                    >
                      <span className="hk-source-skill-name">
                        {item.name ?? item.path}
                        {added.includes(item) && <StatusChip variant="success">New</StatusChip>}
                      </span>
                      <span className="hk-finding-code">{item.path || "The repository itself"}</span>
                      {item.description && <span className="hk-source-skill-text">{item.description}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {listing && listing.unlisted > 0 && <p className="hk-scan-note">{listing.unlisted} more are not listed: it holds too many.</p>}
          </section>
        );
      })}

      {view?.listing && skill && (
        <SkillPanel
          key={`${view.source.url}\n${view.listing.commit}\n${skill.path}`}
          url={view.source.url}
          commit={view.listing.commit}
          skill={skill}
          targets={targets}
          onClose={close}
        />
      )}
    </div>
  );
}
