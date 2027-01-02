import { basename } from "node:path";

/**
 * The message for a command that needs a harness.yaml and found none. Names
 * the next step, because this is where a new user lands after running a
 * command from the docs in a project that has no harness.yaml yet. A missing
 * file under another name is more likely a typo, so that gets no advice.
 */
export function missingProfileMessage(resolved: string): string {
  const first = `No harness.yaml found at ${resolved}.`;
  if (basename(resolved) !== "harness.yaml") return first;
  return [
    first,
    "  harness-kit import   build one from the AI tool config in this project",
    "  harness-kit init     start from a template",
  ].join("\n");
}
