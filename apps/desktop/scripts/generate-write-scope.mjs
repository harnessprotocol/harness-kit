#!/usr/bin/env node
/**
 * Emit the Rust side's user-scope write allowlist, and the webview's home
 * read scope, from the surface registry.
 *
 * The registry is TypeScript, but the Tauri command that performs a
 * user-scope write must validate paths itself — trusting the webview to pass
 * a correct allowlist would defeat the point of validating in Rust at all.
 * So the allowlist is generated here and embedded with include_str!, and a
 * test asserts the checked-in file still matches the registry.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { detectionTargets, homeReadScope, homeWriteScope, projectWriteScope } from "@harness-kit/core";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "src-tauri", "generated", "write-scope.json");
const readOut = join(here, "..", "src-tauri", "generated", "read-scope.json");

const scope = Object.fromEntries([
  ...["darwin", "linux", "win32"].map((platform) => {
    const { files, directories } = homeWriteScope(platform);
    return [platform, { files: [...files].sort(), directories: [...directories].sort() }];
  }),
  // Project-relative stores: what a granted project root may receive. Same
  // derivation as the home lists, so the two cannot drift apart in kind.
  ["project", (({ files, directories }) => ({ files: [...files].sort(), directories: [...directories].sort() }))(projectWriteScope())],
]);

writeFileSync(out, `${JSON.stringify(scope, null, 2)}\n`);
console.log(`wrote ${out}`);

// The home paths Machine observation reads (read-only stores included), and
// the app bundle and binary names detection looks up. Rust grants the paths to
// the webview's fs scope at startup (read_scope.rs); the webview has no
// command that can add read paths. A runtime definitions bundle cannot widen
// this list: it is fixed at build time.
const readScope = Object.fromEntries([
  ...["darwin", "linux", "win32"].map((platform) => {
    const { files, directories } = homeReadScope(platform);
    return [platform, { files: [...files].sort(), directories: [...directories].sort() }];
  }),
  ["detection", detectionTargets()],
]);

writeFileSync(readOut, `${JSON.stringify(readScope, null, 2)}\n`);
console.log(`wrote ${readOut}`);
