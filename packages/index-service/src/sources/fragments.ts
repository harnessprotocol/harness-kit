import type { ExtractedFile } from "../archive.js";
import { basename, str, text, yaml, type DiscoveredItem } from "./common.js";

function isHarnessFile(path: string): boolean {
  const b = basename(path);
  return b === "harness.yaml" || b.endsWith(".harness.yaml");
}

export function findFragments(repo: string, files: ExtractedFile[]): { items: DiscoveredItem[]; errors: string[] } {
  const items: DiscoveredItem[] = [];
  const errors: string[] = [];
  for (const file of files) {
    if (!isHarnessFile(file.path)) continue;
    let doc: unknown;
    try {
      doc = yaml(text(file));
    } catch {
      errors.push(`invalid-yaml:${file.path}`);
      continue;
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) continue;
    const d = doc as Record<string, unknown>;
    if (d.kind !== "fragment") continue;
    const meta = d.metadata && typeof d.metadata === "object" ? (d.metadata as Record<string, unknown>) : {};
    const b = basename(file.path);
    items.push({
      kind: "workflow",
      name: str(meta.name) ?? (b.replace(/\.?harness\.yaml$/, "") || b),
      description: str(meta.description) ?? "",
      repo,
      path: file.path,
      files: [file],
      via: "fragment",
    });
  }
  return { items, errors };
}
