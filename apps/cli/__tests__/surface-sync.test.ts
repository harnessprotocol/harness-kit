import { chmod, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { surfaceSyncCommand } from "../src/commands/surface-sync.js";
import { CliTestEnv } from "./helpers/cli-test-env.js";
import { fakeSecret } from "../../../packages/core/__tests__/helpers/fake-secret.js";

/**
 * Task 10 / AC-27, AC-28, AC-38. Every test runs in a fresh temp HOME so the
 * real machine's config is never read or written.
 */
describe.sequential("cross-surface sync", () => {
  let root: string;
  let project: string;
  let home: string;
  let originalCwd: string;
  let env: CliTestEnv;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "harness-surface-sync-"));
    project = join(root, "project");
    home = join(root, "home");
    await mkdir(project, { recursive: true });
    await mkdir(join(home, ".claude"), { recursive: true });
    await mkdir(join(home, ".cursor"), { recursive: true });
    // claude-code has an MCP server; cursor is detected but does not.
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: { postgres: { type: "stdio", command: "pg-mcp", args: ["--local"] } },
      }),
    );
    await writeFile(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: {} }));
    originalCwd = process.cwd();
    process.chdir(project);
    vi.stubEnv("HOME", home);
    // Binary detection reads PATH; keep the machine's real CLIs out of the fleet.
    vi.stubEnv("PATH", join(root, "no-bin"));
    env = new CliTestEnv();
    env.setup();
  });

  afterEach(() => {
    env.restore();
    process.chdir(originalCwd);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("reports without writing when bare", async () => {
    const before = await readFile(join(home, ".cursor", "mcp.json"), "utf8");
    await surfaceSyncCommand({});
    const output = env.consoleLog.join("\n");
    expect(output).toContain("Nothing has been written.");
    expect(await readFile(join(home, ".cursor", "mcp.json"), "utf8")).toBe(before);
  });

  it("treats a surface found only by a PATH binary as installed", async () => {
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "devin-desktop"), "#!/bin/sh\n");
    await chmod(join(bin, "devin-desktop"), 0o755);
    vi.stubEnv("PATH", bin);
    await surfaceSyncCommand({ only: ["mcp-server"], json: true });
    const payload = JSON.parse(env.consoleLog.join("\n"));
    expect(payload.actions.some((entry: { to: string }) => entry.to === "devin")).toBe(true);
  });

  it("shows the exact CLI invocation for every proposed action (AC-28)", async () => {
    await surfaceSyncCommand({ only: ["mcp-server"], json: true });
    const payload = JSON.parse(env.consoleLog.join("\n"));
    const action = payload.actions.find((entry: { to: string }) => entry.to === "grok-build");
    expect(action.cli).toContain("--from claude-code");
    expect(action.cli).toContain("--to grok-build");
    expect(action.cli).toContain("--only mcp-server:postgres");
    expect(action.cli).toContain("--yes");
  });

  it("applies only with --yes", async () => {
    await surfaceSyncCommand({ only: ["mcp-server:postgres"], to: ["grok-build"], yes: true });
    const after = JSON.parse(await readFile(join(home, ".cursor", "mcp.json"), "utf8"));
    expect(after.mcpServers.postgres).toMatchObject({ type: "stdio", command: "pg-mcp" });
  });

  it("writes several resources into one file in a single run", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          postgres: { type: "stdio", command: "pg-mcp" },
          github: { type: "stdio", command: "gh-mcp" },
          linear: { type: "http", url: "https://mcp.linear.app/mcp" },
        },
      }),
    );
    await mkdir(join(home, ".codex"), { recursive: true });
    await surfaceSyncCommand({ only: ["mcp-server"], from: "claude-code", yes: true });
    expect(env.consoleLog.join("\n")).toContain("Applied 6 action(s).");
    const grok = JSON.parse(await readFile(join(home, ".cursor", "mcp.json"), "utf8"));
    expect(Object.keys(grok.mcpServers).sort()).toEqual(["github", "linear", "postgres"]);
    const codex = await readFile(join(home, ".codex", "config.toml"), "utf8");
    for (const name of ["github", "linear", "postgres"]) expect(codex).toContain(`[mcp_servers.${name}]`);
  });

  it("copies a server's secret references to Codex without calling the copy lossy", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { gh: { type: "stdio", command: "gh-mcp", env: { GH_TOKEN: "${GH_TOKEN}" } } } }),
    );
    await writeFile(join(home, ".claude", "CLAUDE.md"), "Be brief.\n");
    await mkdir(join(home, ".codex"), { recursive: true });
    await surfaceSyncCommand({ from: "claude-code", to: ["codex"] });
    expect(env.consoleLog.join("\n")).toContain("mcp-server:gh");
    expect(env.consoleLog.join("\n")).toContain("instructions:User instructions");
    expect(env.consoleLog.join("\n")).not.toContain("lossy");
    await surfaceSyncCommand({ from: "claude-code", to: ["codex"], yes: true });
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toContain('env_vars = ["GH_TOKEN"]');
  });

  it("copies from a tool that has the server on when another has it switched off", async () => {
    await mkdir(join(home, ".harness", "off"), { recursive: true });
    const entry = { type: "stdio", command: "gh-mcp" };
    await writeFile(
      join(home, ".harness", "off", "servers.json"),
      JSON.stringify({ version: 1, servers: [{ surface: "claude-code", file: ".claude.json", name: "gh", entry }] }),
    );
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(join(home, ".codex", "config.toml"), '[mcp_servers.gh]\ncommand = "gh-mcp"\n');
    await surfaceSyncCommand({ only: ["mcp-server:gh"], yes: true });
    const grok = JSON.parse(await readFile(join(home, ".cursor", "mcp.json"), "utf8"));
    expect(grok.mcpServers.gh.command).toBe("gh-mcp");
    expect(await readFile(join(home, ".claude.json"), "utf8")).not.toContain("gh-mcp");
  });

  it("honours --dry-run even alongside --yes", async () => {
    const before = await readFile(join(home, ".cursor", "mcp.json"), "utf8");
    await surfaceSyncCommand({ to: ["grok-build"], yes: true, dryRun: true });
    expect(await readFile(join(home, ".cursor", "mcp.json"), "utf8")).toBe(before);
  });

  it("errors with the install mapping for retired flags (AC-38)", async () => {
    await expect(surfaceSyncCommand({ frozen: true })).rejects.toThrow(/harness-kit install --frozen/);
    await expect(surfaceSyncCommand({ locked: true })).rejects.toThrow(/harness-kit install --locked/);
  });

  it("rejects an unknown surface by name", async () => {
    await expect(surfaceSyncCommand({ from: "emacs" })).rejects.toThrow(/unknown surface/);
  });

  it("filters by --to", async () => {
    await surfaceSyncCommand({ to: ["grok-build"], json: true });
    const payload = JSON.parse(env.consoleLog.join("\n"));
    expect(payload.actions.every((entry: { to: string }) => entry.to === "grok-build")).toBe(true);
  });

  it("reports up-to-date rather than re-writing after a successful apply", async () => {
    await surfaceSyncCommand({ only: ["mcp-server:postgres"], to: ["grok-build"], yes: true });
    env.consoleLog.length = 0;
    await surfaceSyncCommand({ only: ["mcp-server:postgres"], to: ["grok-build"], json: true });
    const payload = JSON.parse(env.consoleLog.join("\n"));
    // The gap is closed, so there is no longer an action proposed at all.
    expect(payload.actions.filter((e: { status: string }) => e.status === "ready")).toEqual([]);
  });

  it("generates agent prompts without applying (AC-11)", async () => {
    const before = await readFile(join(home, ".cursor", "mcp.json"), "utf8");
    await surfaceSyncCommand({ to: ["grok-build"], prompt: true });
    const output = env.consoleLog.join("\n");
    expect(output).toContain("postgres");
    expect(output).toContain(".cursor/mcp.json");
    expect(await readFile(join(home, ".cursor", "mcp.json"), "utf8")).toBe(before);
  });

  it("persists prompts to --out with restrictive permissions (AC-35)", async () => {
    const out = join(root, "prompt.md");
    await surfaceSyncCommand({ to: ["grok-build"], prompt: true, out });
    const written = await readFile(out, "utf8");
    expect(written).toContain("postgres");
    const { stat } = await import("node:fs/promises");
    expect((await stat(out)).mode & 0o777).toBe(0o600);
  });

  it("keeps secrets out of generated prompts by default (AC-22)", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          postgres: { type: "stdio", command: "pg-mcp", env: { API_TOKEN: fakeSecret("sk-", "live-abc123") } },
        },
      }),
    );
    await surfaceSyncCommand({ to: ["grok-build"], prompt: true });
    const output = env.consoleLog.join("\n");
    expect(output).not.toContain(fakeSecret("sk-", "live-abc123"));
    expect(output).toContain("HARNESS_API_TOKEN");
  });

  it("records the apply in the rollback ledger with a usable manifest", async () => {
    await surfaceSyncCommand({ only: ["mcp-server:postgres"], to: ["grok-build"], yes: true });
    const { SqliteStateStore } = await import("../src/state/sqlite-store.js");
    const store = await SqliteStateStore.open(join(home, ".harness", "harness.db"));
    try {
      const listed = await store.listTransactions();
      expect(listed.length).toBeGreaterThan(0);
      const record = listed[0]!;
      expect(record.surfaces).toContain("grok-build");
      // Previously [] on every row, because an empty change list was passed
      // to the ledger — which rollback --list then rendered as "[]".
      expect(record.roots).toEqual(["home"]);
      // The recorded manifest must actually exist, or the rollback point is
      // fiction. This is the assertion the original test lacked.
      const { access } = await import("node:fs/promises");
      await expect(access(join(record.manifestRoot, record.manifestPath))).resolves.toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it("records a project-scope apply against the project root", async () => {
    await writeFile(
      join(project, ".mcp.json"),
      JSON.stringify({ mcpServers: { local: { type: "stdio", command: "local-mcp" } } }),
    );
    await mkdir(join(project, ".cursor"), { recursive: true });
    await surfaceSyncCommand({
      only: ["mcp-server:local"],
      to: ["grok-build"],
      scope: "project",
      yes: true,
    });
    const { SqliteStateStore } = await import("../src/state/sqlite-store.js");
    const store = await SqliteStateStore.open(join(home, ".harness", "harness.db"));
    try {
      const record = (await store.listTransactions())[0]!;
      expect(record.roots).toEqual(["project"]);
      // Hardcoding manifestRoot to home pointed rollback at a path that does
      // not exist, so a project-scope write had no recovery path at all.
      const { access } = await import("node:fs/promises");
      await expect(access(join(record.manifestRoot, record.manifestPath))).resolves.toBeUndefined();
    } finally {
      await store.close();
    }
  });

  /**
   * `--only` regression. Commander treats an option as variadic only when its
   * value name is a plain identifier ending in `...`; the declaration read
   * `<kind[:name]...>`, so the value arrived as a STRING and `.map` threw.
   * Every `sync --only` crashed, for every kind — including the plugin
   * filters the broker now depends on.
   */
  describe("--only accepts what commander actually delivers", () => {
    it("does not crash when --only arrives as a bare string", async () => {
      await surfaceSyncCommand({ only: "mcp-server" } as never);
      expect(env.getLog()).not.toContain("is not a function");
      expect(env.getLog()).toContain("mcp-server:postgres");
    });

    it("accepts the array form too", async () => {
      await surfaceSyncCommand({ only: ["mcp-server"] } as never);
      expect(env.getLog()).toContain("mcp-server:postgres");
    });

    it("still filters by kind:name, and excludes a non-matching name", async () => {
      await surfaceSyncCommand({ only: "mcp-server:postgres" } as never);
      expect(env.getLog()).toContain("mcp-server:postgres");

      env.restore();
      env = new CliTestEnv();
      env.setup();
      await surfaceSyncCommand({ only: "mcp-server:nothing-by-this-name" } as never);
      expect(env.getLog()).not.toContain("mcp-server:postgres");
    });
  });

  /**
   * AC-11 covers "any gap OR diff". The CLI walked only the gap list, so the
   * `harness-kit sync …` command the desktop printed for a diff cell silently
   * did nothing — action surface (b) was missing for half the AC.
   */
  describe("reconciling a diff, not just closing a gap", () => {
    async function seedDiff(): Promise<void> {
      await writeFile(
        join(home, ".cursor", "mcp.json"),
        JSON.stringify({ mcpServers: { postgres: { command: "pg-B", args: ["--from-cursor"] } } }),
      );
    }

    it("offers an action when both surfaces hold the row with different content", async () => {
      await seedDiff();
      await surfaceSyncCommand({ from: "claude-code", to: ["grok-build"], only: "mcp-server" } as never);
      expect(env.getLog()).toContain("mcp-server:postgres");
      expect(env.getLog()).not.toContain("No gaps to close");
    });

    it("applies it, replacing the target's version", async () => {
      await seedDiff();
      await surfaceSyncCommand({
        from: "claude-code",
        to: ["grok-build"],
        only: "mcp-server",
        yes: true,
      } as never);
      const after = JSON.parse(await readFile(join(home, ".cursor", "mcp.json"), "utf8")) as {
        mcpServers: { postgres: { command: string } };
      };
      expect(after.mcpServers.postgres.command).toBe("pg-mcp");
    });

    async function seedSkillDiff(): Promise<void> {
      const head = ["---", "name: reviewer", "---", ""].join("\n");
      await mkdir(join(home, ".claude", "skills", "reviewer"), { recursive: true });
      await mkdir(join(home, ".cursor", "skills", "reviewer"), { recursive: true });
      await writeFile(join(home, ".claude", "skills", "reviewer", "SKILL.md"), `${head}# A`);
      await writeFile(join(home, ".cursor", "skills", "reviewer", "SKILL.md"), `${head}# B`);
    }

    it("names each field it will replace, and does not call it lossy", async () => {
      // "lossy" means the target cannot EXPRESS the resource. An overwrite
      // means it holds a different version this action replaces. Both set
      // requiresConfirmation, and reporting the second as the first told the
      // user the opposite of what was happening — while the field carrying
      // the real information was dropped.
      // A skill copy between these two surfaces has NO capability loss, so
      // "lossy" appearing at all would be the mislabel this guards against.
      await seedSkillDiff();
      await surfaceSyncCommand({ from: "claude-code", to: ["grok-build"], only: "skill" } as never);
      const log = env.getLog();
      expect(log).toContain("replaces content");
      expect(log).not.toContain("lossy");
    });

    it("honours --to when choosing diff targets", async () => {
      await seedDiff();
      await surfaceSyncCommand({ from: "claude-code", to: ["codex"], only: "mcp-server" } as never);
      expect(env.getLog()).not.toContain("→ grok-build");
    });

    it("tells an agent the target ALREADY has it, not that it is missing", async () => {
      await seedSkillDiff();
      await surfaceSyncCommand({
        from: "claude-code",
        to: ["grok-build"],
        only: "skill",
        prompt: true,
      } as never);
      const log = env.getLog();
      expect(log).toContain("ALREADY has this");
      expect(log).not.toContain("missing from Cursor");
      expect(log).toContain("This REPLACES the following");
    });

    it("offers NOTHING without --from, rather than guessing a winner", async () => {
      // A diff pair is unordered. Picking a side unasked is exactly what the
      // M2 deferral of this case warned against.
      await seedDiff();
      await surfaceSyncCommand({ only: "mcp-server" } as never);
      expect(env.getLog()).toContain("No gaps to close");
    });
  });
});
