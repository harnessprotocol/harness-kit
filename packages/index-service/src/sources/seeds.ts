import { readFileSync } from "node:fs";
import { REPO_RE } from "./common.js";

// src/sources/ in source and tests, dist/ once bundled.
const CANDIDATES = ["../../seeds.json", "../seeds.json"];

export function loadSeeds(): string[] {
  for (const rel of CANDIDATES) {
    let raw: string;
    try {
      raw = readFileSync(new URL(rel, import.meta.url), "utf8");
    } catch {
      continue;
    }
    const doc: unknown = JSON.parse(raw);
    if (!Array.isArray(doc) || !doc.every((r) => typeof r === "string" && REPO_RE.test(r))) {
      throw new Error("seeds.json must be an array of owner/repo strings");
    }
    return doc as string[];
  }
  throw new Error("seeds.json not found");
}
