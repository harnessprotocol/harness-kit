import type { FsProvider } from "../fs-provider.js";
import { SURFACES } from "../surfaces/registry.js";
import type { DetectedPlatform } from "../types.js";

// Probes come from the surface registry: a surface's project-scope `detect`
// paths are confident indicators, and its `ambiguousDetect` paths (AGENTS.md,
// a bare .github) only suggest it, because other tools read them too. A
// project with AGENTS.md but no tool-specific directory surfaces as
// needsConfirmation instead of a silent miss. Surfaces with no project probe
// (claude-desktop, copilot-cli) are never reported here. pi is detectable
// even though it has no compile adapter.

export async function detectPlatforms(
  fs: FsProvider,
): Promise<DetectedPlatform[]> {
  const cwd = fs.cwd();
  const results: DetectedPlatform[] = [];

  for (const surface of SURFACES) {
    const confident = surface.detect.filter((p) => p.scope === "project").map((p) => p.path);
    if (confident.length === 0) continue;
    const ambiguous = surface.ambiguousDetect ?? [];
    const allPaths = [...confident, ...ambiguous];

    const checks = await Promise.all(
      allPaths.map(async (p) => ({
        path: p,
        exists: await fs.exists(fs.joinPath(cwd, p)),
        ambiguous: ambiguous.includes(p),
      })),
    );

    const foundIndicators = checks.filter((c) => c.exists && !c.ambiguous).map((c) => c.path);
    const foundAmbiguous = checks.filter((c) => c.exists && c.ambiguous).map((c) => c.path);
    const allFound = [...foundIndicators, ...foundAmbiguous];

    if (allFound.length > 0) {
      results.push({
        platform: surface.id,
        indicators: allFound,
        needsConfirmation: foundIndicators.length === 0 && foundAmbiguous.length > 0,
      });
    }
  }

  return results;
}
