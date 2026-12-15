import type { FsProvider } from "../fs-provider.js";
import { readPortabilityState } from "../portability/state.js";
import { computeFileHash } from "./check.js";
import { findMarkerBlock } from "./markers.js";

/** Older apply versions used "resolved" for every profile. Only migrate a
 * block if the transaction owns this exact file and its bytes still match.
 * Check uses the same view without writing it to disk. */
export async function normalizeAppliedMarkers(
  fs: FsProvider, path: string, text: string, name: string,
): Promise<string> {
  if (!text.includes("<!-- BEGIN harness:")) return text;
  const statePath = fs.joinPath(fs.cwd(), ".harness/state.json");
  if (!(await fs.exists(statePath))) return text;
  const state = readPortabilityState(await fs.readFile(statePath));
  const owner = state.ownership.find(entry => entry.managed &&
    ["operational", "behavioral", "identity", "constraints"].includes(entry.slot) &&
    fs.joinPath(fs.cwd(), entry.path) === path &&
    entry.digest === "sha256:" + computeFileHash(text));
  if (!owner) return text;
  const previous = owner.markerName ?? "resolved";
  if (previous === name || typeof previous !== "string") return text;
  const slots = owner.slot === "operational" ? ["operational", "constraints"] : [owner.slot];
  const lines = text.split("\n");
  for (const slot of slots) {
    const legacy = findMarkerBlock(text, previous, slot);
    if (!legacy || findMarkerBlock(text, name, slot)) continue;
    lines[legacy.startLine] = `<!-- BEGIN harness:${name}:${slot} -->`;
    lines[legacy.endLine] = `<!-- END harness:${name}:${slot} -->`;
  }
  return lines.join("\n");
}
