import { isRecord } from "../utils/is-record.js";

/**
 * Skills the user keeps at their installed version, so no update is shown for
 * them. Home-relative. One pin per skill and folder kind.
 */
export const SKILL_PINS_FILE = ".harness/skill-pins.json";

export interface SkillPin {
  itemId: string;
  name: string;
  scope: "user" | "project";
  pinnedAt: string;
}

const same = (a: Omit<SkillPin, "pinnedAt">, b: Omit<SkillPin, "pinnedAt">) =>
  a.itemId === b.itemId && a.name === b.name && a.scope === b.scope;

/** Throws on a file that is not in the expected form, so a write never replaces what it cannot read. */
export function parseSkillPins(text: string | null): SkillPin[] {
  if (text === null || text.trim() === "") return [];
  const root: unknown = JSON.parse(text);
  if (!isRecord(root) || !Array.isArray(root.pins)) throw new Error(`~/${SKILL_PINS_FILE} is not in the expected form`);
  return root.pins.filter(
    (pin): pin is SkillPin =>
      isRecord(pin) &&
      typeof pin.itemId === "string" &&
      typeof pin.name === "string" &&
      (pin.scope === "user" || pin.scope === "project") &&
      typeof pin.pinnedAt === "string",
  );
}

export const isSkillPinned = (pins: readonly SkillPin[], skill: Omit<SkillPin, "pinnedAt">): boolean =>
  pins.some((pin) => same(pin, skill));

/** The file's new text with this skill pinned or not. */
export function setSkillPin(text: string | null, skill: Omit<SkillPin, "pinnedAt">, pinned: boolean, now: string): string {
  const { itemId, name, scope } = skill;
  const rest = parseSkillPins(text).filter((pin) => !same(pin, skill));
  const pins = pinned ? [...rest, { itemId, name, scope, pinnedAt: now }] : rest;
  return `${JSON.stringify({ version: 1, pins }, null, 2)}\n`;
}
