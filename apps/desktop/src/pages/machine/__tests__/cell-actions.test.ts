import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The wiring test the plan promised and the first pass skipped: every layer
 * was covered in isolation (core's ledger function, the bridge class, the Rust
 * command) and NOTHING executed applyCellActionViaTauri — so deleting the
 * whole recording block would have failed zero tests.
 */
const invoke = vi.hoisted(() => vi.fn());
const homeDir = vi.hoisted(() => vi.fn(async () => "/home/user"));
const applyCellAction = vi.hoisted(() => vi.fn() as unknown as ReturnType<typeof vi.fn> & ((...args: unknown[]) => unknown));
const recordAppliedTransaction = vi.hoisted(
  () =>
    vi.fn(
      async (..._args: unknown[]): Promise<{ recorded: boolean; error?: string }> => ({
        recorded: true,
      }),
    ),
);

const applyPluginCellAction = vi.hoisted(() => vi.fn() as unknown as ReturnType<typeof vi.fn> & ((...args: unknown[]) => unknown));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir }));
vi.mock("@harness-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@harness-kit/core")>();
  return { ...actual, applyCellAction, applyPluginCellAction, recordAppliedTransaction };
});

const { applyCellActionViaTauri, divergentTargets, presentSources } = await import("../cell-actions");
const { TauriProcessRunner } = await import("../../../lib/process-runner");
const { TauriFsProvider } = await import("../../../lib/harness-fs");

function view(changePath = "/home/user/.cursor/mcp.json") {
  return {
    request: {
      kind: "mcp-server" as const,
      name: "Postgres",
      from: "claude-code" as const,
      to: "grok-build" as const,
      scope: "user" as const,
    },
    plan: {
      supported: true,
      changes: [{ path: changePath, before: "{}", after: '{"a":1}' }],
      noop: false,
      carriesSecret: false,
      loss: null,
      requiresConfirmation: false,
    },
    cli: "harness-kit sync ...",
    prompt: "...",
  } as never;
}

describe("applyCellActionViaTauri records a rollback point", () => {
  beforeEach(() => {
    invoke.mockReset();
    applyCellAction.mockReset();
    recordAppliedTransaction.mockClear();
    applyCellAction.mockResolvedValue({
      committed: true,
      written: [".cursor/mcp.json"],
      removed: [],
      rolledBack: [],
      backupDir: ".harness/backups/ts",
      manifestPath: ".harness/backups/ts/transaction.json",
    });
  });

  it("records the apply, with home-derived roots and manifest root", async () => {
    await applyCellActionViaTauri(view(), true);

    expect(recordAppliedTransaction).toHaveBeenCalledTimes(1);
    const [, changes, input] = recordAppliedTransaction.mock.calls[0] as unknown as [
      unknown,
      Array<{ root: string; path: string; before: string | null; after: string | null }>,
      { manifestRoot: string; surfaces: string[]; identityKeys: string[]; copiedFrom?: string },
    ];
    // Rust writes the audit entry (from, to, what, when) from this.
    expect(input.copiedFrom).toBe("claude-code");
    // roots is derived from these — an empty array here is the M2 bug.
    expect(changes).toEqual([
      { root: "home", path: ".cursor/mcp.json", before: "{}", after: '{"a":1}' },
    ]);
    expect(input.manifestRoot).toBe("/home/user");
    expect(input.surfaces).toEqual(["grok-build"]);
    expect(input.identityKeys).toEqual(["mcp-server:postgres"]);
  });

  it("returns the ledger failure instead of only logging it", async () => {
    recordAppliedTransaction.mockResolvedValueOnce({
      recorded: false,
      error: "database is locked",
    });
    const applied = await applyCellActionViaTauri(view(), true);
    expect(applied.ledgerError).toContain("database is locked");
    // The write itself still succeeded — degrade, don't fail.
    expect(applied.written).toEqual([".cursor/mcp.json"]);
  });

  it("does not record a no-op apply", async () => {
    const empty = view();
    (empty as { plan: { changes: unknown[] } }).plan.changes = [];
    await applyCellActionViaTauri(empty, true);
    expect(recordAppliedTransaction).not.toHaveBeenCalled();
  });

  it("refuses to record a change outside the home root", async () => {
    // The ledger hardcodes root "home"; a path outside it must fail loudly
    // rather than be recorded under a root it does not belong to.
    await expect(applyCellActionViaTauri(view("/etc/passwd"), true)).rejects.toThrow(
      /outside the home root/,
    );
  });

  it("passes the loss acknowledgement through rather than forcing true", async () => {
    await applyCellActionViaTauri(view(), false);
    const call = applyCellAction.mock.calls[0] as unknown as unknown[];
    expect(call[2]).toMatchObject({ confirmed: false });
  });
});

describe("divergentTargets (AC-11 diff case)", () => {
  const cell = (status: string, digest?: string) => ({
    status,
    entries: [],
    ...(digest === undefined ? {} : { effectiveDigest: digest }),
  });

  const row = {
    key: "mcp-server:postgres",
    kind: "mcp-server" as const,
    name: "postgres",
    cells: {
      "claude-code": cell("present", "sha256:aaa"),
      "grok-build": cell("present", "sha256:bbb"),
      codex: cell("present", "sha256:aaa"),
      "copilot-cli": cell("absent"),
      pi: cell("not-applicable"),
    },
  } as never;

  it("lists surfaces that HAVE the row with different content", () => {
    expect(divergentTargets(row, "claude-code")).toEqual(["grok-build"]);
  });

  it("excludes surfaces holding identical content", () => {
    // codex matches claude-code's digest — nothing to reconcile.
    expect(divergentTargets(row, "claude-code")).not.toContain("codex");
  });

  it("excludes absent and not-applicable cells, which are not diffs", () => {
    const targets = divergentTargets(row, "claude-code");
    expect(targets).not.toContain("copilot-cli");
    expect(targets).not.toContain("pi");
  });

  it("returns nothing when the source itself is not present", () => {
    expect(divergentTargets(row, "copilot-cli")).toEqual([]);
  });
});

describe("plugin cell actions run through the installer bridge (AC-15, AC-22)", () => {
  function pluginView(to: "codex" | "pi" = "codex") {
    return {
      request: { from: "claude-code", to, kind: "plugin", name: "a@b", scope: "user" },
      plan: {
        supported: true,
        changes: [],
        noop: false,
        carriesSecret: false,
        loss: null,
        requiresConfirmation: false,
        plugin: { kind: "native", action: "install", plan: { supported: true } },
      },
      cli: "harness-kit sync ...",
      prompt: "",
    } as never;
  }

  beforeEach(() => {
    applyCellAction.mockReset();
    applyPluginCellAction.mockReset();
    recordAppliedTransaction.mockClear();
  });

  it("drives applyPluginCellAction with the Tauri runner and fs, and skips the transaction path", async () => {
    applyPluginCellAction.mockResolvedValue({
      status: "installed",
      display: "codex plugin add a@b",
      files: ["/home/user/x"],
    });
    const result = await applyCellActionViaTauri(pluginView("pi"));
    expect(result).toEqual({ written: ["/home/user/x"] });
    const [plan, options] = applyPluginCellAction.mock.calls[0] as unknown as [
      unknown,
      Record<string, unknown>,
    ];
    expect(plan).toHaveProperty("plugin");
    expect(options.runner).toBeInstanceOf(TauriProcessRunner);
    expect(options.fs).toBeInstanceOf(TauriFsProvider);
    expect(options).toMatchObject({
      sourceSurface: "claude-code",
      homeRoot: "/home/user",
      surface: "pi",
      identity: "a@b",
    });
    expect(options).not.toHaveProperty("state");
    expect(typeof options.now).toBe("string");
    expect(applyCellAction).not.toHaveBeenCalled();
    expect(recordAppliedTransaction).not.toHaveBeenCalled();
  });

  it("throws the reason of a refused outcome", async () => {
    applyPluginCellAction.mockResolvedValue({ status: "refused", reason: "codex is not installed" });
    await expect(applyCellActionViaTauri(pluginView())).rejects.toThrow("codex is not installed");
  });

  it("throws the reason of a failed outcome", async () => {
    applyPluginCellAction.mockResolvedValue({ status: "failed", reason: "exit 1: boom" });
    await expect(applyCellActionViaTauri(pluginView())).rejects.toThrow("exit 1: boom");
  });

  it("still sends a non-plugin plan through the transaction engine (AC-22)", async () => {
    applyCellAction.mockResolvedValue({ committed: true, written: [".cursor/mcp.json"], removed: [] });
    await applyCellActionViaTauri(view());
    expect(applyCellAction).toHaveBeenCalledTimes(1);
    expect(applyPluginCellAction).not.toHaveBeenCalled();
  });
});

describe("switched-off copies", () => {
  it("are neither copied from nor offered as a different version", () => {
    const cell = (digest: string, off?: true) => ({ status: "present", effectiveDigest: digest, entries: [], off });
    const row = { cells: { "claude-code": cell("a"), codex: cell("b", true), gemini: cell("c") } } as never;
    expect(presentSources(row)).toEqual(["claude-code", "gemini"]);
    expect(divergentTargets(row, "claude-code")).toEqual(["gemini"]);
  });
});
