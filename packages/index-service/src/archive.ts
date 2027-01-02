// The archive reader lives in core and is shared with the CLI, which installs single skills under
// the smaller DEFAULT_CAPS. The index takes larger items: a plugin is often a whole repository.
import { DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, type Caps, type RepoBounds } from "@harness-kit/core/node";
export { DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, extractArchive, extractRepoArchive } from "@harness-kit/core/node";
export type { Caps, ExtractedFile, ExtractResult, RepoBounds, RepoExtract, RepoExtractResult } from "@harness-kit/core/node";

const MIB = 1024 * 1024;

/**
 * What one indexed item, and the archive the scan job unpacks, may hold. Measured 2027-01-02 on the
 * 60 unscanned plugins among the 100 most popular: 52 fit these, and 13 of the 52 hold links, which
 * are refused whatever the size. After a change the next crawl reads the repos skipped for size
 * again (`CAPS_KEY`).
 */
export const INDEX_CAPS: Caps = { ...DEFAULT_CAPS, maxFiles: 10_000, maxFileBytes: 25 * MIB, maxTotalBytes: 100 * MIB };

/** `keepTotalBytes` leaves room for one item at its cap plus the repo's manifests. */
export const INDEX_REPO_BOUNDS: RepoBounds = { ...DEFAULT_REPO_BOUNDS, keepFileBytes: INDEX_CAPS.maxFileBytes, keepTotalBytes: 112 * MIB };
