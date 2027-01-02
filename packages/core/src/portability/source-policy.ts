import type { HarnessPolicy, PolicySourceConstraint } from "../types.js";
import { evaluatePolicy } from "./layers.js";
import type { HarnessResource } from "./types.js";

/**
 * Why policy refuses a skill from a repository, or null. `source` is the folder
 * without its commit, `owner/repo/path`. A rule may name the repository, the
 * folder or the pin, so each form is asked about. Letter case is ignored:
 * GitHub ignores it, and a deny rule must not be passed by another spelling.
 */
export function skillSourceRefusal(
  skill: { repository: string; source: string; commit: string; digest: string },
  policies: readonly HarnessPolicy[],
): string | null {
  const { repository, source, commit, digest } = skill;
  const forms = [...new Set([`${source}@${commit}`, source, repository].map((form) => form.toLowerCase()))];
  for (const policy of policies) {
    const results = forms.map((form) =>
      evaluatePolicy({ identity: { kind: "skill", source: form }, revision: { digest } } as HarnessResource, { skills: lowerCased(policy.skills) }),
    );
    const denied = results.flat().find((violation) => violation.rule === "denied-sources");
    if (denied) return denied.detail;
    if (results.every((violations) => violations.some((violation) => violation.rule === "allowed-sources"))) {
      return `source '${source}' is outside the organization allowlist`;
    }
  }
  return null;
}

function lowerCased(rule: PolicySourceConstraint | undefined): PolicySourceConstraint | undefined {
  const lower = (patterns: string[] | undefined) => patterns?.map((pattern) => pattern.toLowerCase());
  return rule && { ...rule, "allowed-sources": lower(rule["allowed-sources"]), "denied-sources": lower(rule["denied-sources"]) };
}
