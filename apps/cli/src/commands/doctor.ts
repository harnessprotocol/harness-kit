import chalk from "chalk";
import { staleSurfaces } from "@harness-kit/core";

interface DoctorFlags {
  json?: boolean;
}

interface DoctorDeps {
  /** Injected clock; defaults to the wall clock. */
  now?: Date;
  log?: (line: string) => void;
}

export interface DoctorResult {
  stale: ReturnType<typeof staleSurfaces>;
}

/**
 * `harness doctor`: warn about surface definitions not checked against vendor
 * docs in over 120 days (AC-24). Warning only; never fails the command.
 */
export async function doctorCommand(
  flags: DoctorFlags = {},
  deps: DoctorDeps = {},
): Promise<DoctorResult> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const stale = staleSurfaces(deps.now ?? new Date());

  if (flags.json) {
    log(JSON.stringify({ staleSurfaces: stale }));
    return { stale };
  }

  for (const entry of stale) {
    log(
      `${chalk.yellow("warn")} ${entry.id} definition last verified ${entry.verifiedAt} (${entry.ageDays} days ago)`,
    );
  }
  if (stale.length === 0) log(chalk.dim("All surface definitions were verified in the last 120 days."));
  return { stale };
}
