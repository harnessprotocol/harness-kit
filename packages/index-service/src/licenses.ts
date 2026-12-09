// SPDX ids whose terms let us show a short excerpt of the item's text (AC-22).
// Exact, case-sensitive match on GitHub's spdx_id; anything else (including
// NOASSERTION and no license) shows only name, description, license and link.
const EXCERPT_OK = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "CC0-1.0",
  "CC-BY-4.0",
  "Unlicense",
  "MPL-2.0",
]);

export function licenseAllowsExcerpt(spdx?: string): boolean {
  return spdx !== undefined && EXCERPT_OK.has(spdx);
}
