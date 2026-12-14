// The archive reader lives in core so the CLI checks a download exactly as the crawler did.
export { DEFAULT_CAPS, DEFAULT_REPO_BOUNDS, extractArchive, extractRepoArchive } from "@harness-kit/core/node";
export type { Caps, ExtractedFile, ExtractResult, RepoBounds, RepoExtract, RepoExtractResult } from "@harness-kit/core/node";
