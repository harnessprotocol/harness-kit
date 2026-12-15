import { basename } from "node:path";

/** Directory names are arbitrary. Only normalize names inferred by the CLI. */
export function inferredProfileName(root: string): string {
  return basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "").slice(0, 64).replace(/-$/, "") || "project";
}
