import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isSkillPinned } from "@harness-kit/core";
import type { InstalledItem, SkillPin } from "@harness-kit/core";
import { checkCopies, findSkillCopies, pinKey, readPins, writePin } from "./skill-updates";
import type { CopyCheck, SkillCopy } from "./skill-updates";

export interface SkillUpdatesState {
  /** Skills with a source on record; null until they are found. */
  copies: readonly SkillCopy[] | null;
  /** Results by folder. */
  checks: ReadonlyMap<string, CopyCheck>;
  checking: boolean;
  /** True once the user has asked for a check. */
  checked: boolean;
  check: () => void;
  isPinned: (copy: SkillCopy) => boolean;
  setPinned: (copy: SkillCopy, pinned: boolean) => Promise<void>;
  /** Copies with a newer version the user has not pinned away. */
  available: readonly SkillCopy[];
}

const NO_CHECKS: ReadonlyMap<string, CopyCheck> = new Map();

/**
 * Newer versions of installed skills. Nothing goes over the network until the
 * user asks; after that, each Machine scan checks again so a result never
 * outlives the files it was about.
 */
export function useSkillUpdates(items: readonly InstalledItem[] | null, projectDir: string | null): SkillUpdatesState {
  const [copies, setCopies] = useState<readonly SkillCopy[] | null>(null);
  const [checks, setChecks] = useState(NO_CHECKS);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [pins, setPins] = useState<readonly SkillPin[]>([]);
  // The project the scan was for. It changes before the new scan lands.
  const project = useRef(projectDir);
  project.current = projectDir;

  useEffect(() => {
    if (!items) return;
    let cancelled = false;
    void Promise.all([findSkillCopies(items, project.current).catch(() => []), readPins().catch(() => [])]).then(([found, pinned]) => {
      if (cancelled) return;
      setChecks(NO_CHECKS);
      setCopies(found);
      setPins(pinned);
    });
    return () => {
      cancelled = true;
    };
  }, [items]);

  const [asked, setAsked] = useState(0);
  const check = useCallback(() => {
    setChecked(true);
    setAsked((count) => count + 1);
  }, []);

  useEffect(() => {
    if (asked === 0 || !copies) return;
    const controller = new AbortController();
    setChecking(true);
    void checkCopies(copies, (dir, result) => setChecks((current) => new Map(current).set(dir, result)), controller.signal).then(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [asked, copies]);

  const isPinned = useCallback((copy: SkillCopy) => isSkillPinned(pins, pinKey(copy)), [pins]);
  const setPinned = useCallback(async (copy: SkillCopy, pinned: boolean) => setPins(await writePin(copy, pinned)), []);

  const available = useMemo(
    () =>
      (copies ?? []).filter((copy) => {
        const result = checks.get(copy.dir);
        return result && "update" in result && result.update.state === "update" && !result.update.latest?.blocked && !isPinned(copy);
      }),
    [copies, checks, isPinned],
  );

  return { copies, checks, checking, checked, check, isPinned, setPinned, available };
}
