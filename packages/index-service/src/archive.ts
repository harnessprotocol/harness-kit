// The archive reader lives in core and is shared with the CLI, which installs single skills under
// the smaller DEFAULT_CAPS. The index takes larger items: a plugin is often a whole repository.
import { DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, type Caps, type RepoBounds } from "@harness-kit/core/node";
export { DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, extractArchive, extractRepoArchive } from "@harness-kit/core/node";
export type { Caps, ExtractedFile, ExtractResult, RepoBounds, RepoExtract, RepoExtractResult } from "@harness-kit/core/node";

const MIB = 1024 * 1024;

/**
 * What one indexed plugin, and the archive the scan job unpacks, may hold (other kinds: `capsFor`). Measured 2027-01-02 on the
 * 60 unscanned plugins among the 100 most popular: 52 fit these, and 13 of the 52 hold links, which
 * are refused whatever the size. After a change the next crawl reads the repos skipped for size
 * again (`CAPS_KEY`).
 */
export const INDEX_CAPS: Caps = { ...DEFAULT_CAPS, maxFiles: 10_000, maxFileBytes: 25 * MIB, maxTotalBytes: 100 * MIB };

/**
 * Largest file whose text is read: by the scanner's rules, as a manifest, as a README. Larger files
 * are still hashed and archived. Some of the rules slow down sharply on longer text, and untrusted
 * files must not be able to stall a run.
 */
export const MAX_TEXT_BYTES = MIB;

/** The caps for an item of `kind`. Only a plugin gets the large ones: the CLI refuses a skill over DEFAULT_CAPS. */
export function capsFor(kind: string, caps: Caps): Caps {
  if (kind === "plugin") return caps;
  return {
    maxFiles: Math.min(caps.maxFiles, DEFAULT_CAPS.maxFiles),
    maxFileBytes: Math.min(caps.maxFileBytes, DEFAULT_CAPS.maxFileBytes),
    maxTotalBytes: Math.min(caps.maxTotalBytes, DEFAULT_CAPS.maxTotalBytes),
    maxDepth: Math.min(caps.maxDepth, DEFAULT_CAPS.maxDepth),
  };
}

/** `keepTotalBytes` leaves room for one item at its cap plus the repo's manifests. */
export const INDEX_REPO_BOUNDS: RepoBounds = { ...DEFAULT_REPO_BOUNDS, keepFileBytes: INDEX_CAPS.maxFileBytes, keepTotalBytes: 112 * MIB };
