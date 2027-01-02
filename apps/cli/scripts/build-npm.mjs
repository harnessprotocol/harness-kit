#!/usr/bin/env node
// Builds the publishable `harness-kit` npm package into apps/cli/npm-dist/.
//
//   node scripts/build-npm.mjs [version]
//
// The version defaults to HK_NPM_VERSION, then apps/cli/package.json.
// Publish from npm-dist/ (never from apps/cli/).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(cliRoot, "..", "..");
const outDir = join(cliRoot, "npm-dist");
const readJson = (p) => JSON.parse(readFileSync(p, "utf-8"));

const cliPkg = readJson(join(cliRoot, "package.json"));
const version = process.argv[2] || process.env.HK_NPM_VERSION || cliPkg.version;
if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.]+)?$/.test(version)) {
  console.error(`'${version}' is not a valid semver string`);
  process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });

const tsup = spawnSync(
  join(cliRoot, "node_modules", ".bin", "tsup"),
  ["--config", "tsup.config.npm.ts"],
  { cwd: cliRoot, stdio: "inherit", env: { ...process.env, HK_NPM_VERSION: version } },
);
if (tsup.status !== 0) process.exit(tsup.status ?? 1);

// Third-party runtime deps of the CLI and the workspace packages it inlines.
// First declaration wins; core is read before exchange so its tighter
// @noble/hashes range (which satisfies both) is kept.
const dependencies = {};
for (const dir of [
  join(cliRoot),
  join(repoRoot, "packages", "core"),
  join(repoRoot, "packages", "exchange"),
  join(repoRoot, "packages", "shared"),
]) {
  for (const [name, range] of Object.entries(readJson(join(dir, "package.json")).dependencies ?? {})) {
    if (name.startsWith("@harness-kit/")) continue;
    dependencies[name] ??= range;
  }
}

const sorted = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)));

const manifest = {
  name: "@harnessprotocol/cli",
  version,
  description: "See what every AI coding tool on your machine has set up, copy what one is missing, and keep them in step from one harness.yaml. Claude Code, Codex, Grok Build, Copilot and more.",
  keywords: ["ai", "ai-coding", "claude-code", "codex", "copilot", "cursor", "mcp", "agent-skills", "agents-md", "config-sync", "cli"],
  type: "module",
  bin: { "harness-kit": "dist/index.js", harness: "dist/index.js" },
  files: ["dist", "README.md", "LICENSE"],
  engines: { node: ">=24" },
  license: "Apache-2.0",
  repository: {
    type: "git",
    url: "git+https://github.com/harnessprotocol/harness-kit.git",
    directory: "apps/cli",
  },
  homepage: "https://harnesskit.ai",
  bugs: { url: "https://github.com/harnessprotocol/harness-kit/issues" },
  publishConfig: { access: "public" },
  dependencies: sorted,
};
writeFileSync(join(outDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");

writeFileSync(
  join(outDir, "README.md"),
  `# harness-kit

One setup for every AI coding tool. See the MCP servers, skills and instructions
each tool on your machine has, copy what one is missing, and keep them in step
from one \`harness.yaml\`.

\`\`\`bash
npx @harnessprotocol/cli
\`\`\`

That scans your tools, shows what each holds and where they differ, and asks
before it writes anything. It needs Node.js 24 or later.

\`\`\`bash
npm install -g @harnessprotocol/cli

harness-kit sync       # preview copying what each tool is missing (--yes writes)
harness-kit import     # build a project's harness.yaml from the config it has
harness-kit compile    # write each tool's files from harness.yaml
harness-kit check      # exit 1 when those files no longer match, for CI
\`\`\`

Works with Claude Code, OpenAI Codex, Grok Build (formerly Cursor), GitHub
Copilot, OpenCode, Devin, Gemini CLI, Zed, Cline and
[more](https://harnesskit.ai/tools).

- [Quick start](https://harnesskit.ai/docs/getting-started/quick-start)
- [Desktop app and other installs](https://harnesskit.ai/docs/getting-started/installation)
- [Source and issues](https://github.com/harnessprotocol/harness-kit)
- [Anonymous usage data, and how to turn it off](https://harnesskit.ai/docs/telemetry)
`,
);

mkdirSync(outDir, { recursive: true });
copyFileSync(join(repoRoot, "LICENSE"), join(outDir, "LICENSE"));
console.log(`Built @harnessprotocol/cli@${version} in ${outDir}`);
