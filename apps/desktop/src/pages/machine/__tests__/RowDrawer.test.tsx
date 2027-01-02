import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { GridRow, MachineGap, SurfaceId } from "@harness-kit/core";
import { RowDrawer } from "../RowDrawer";
import { ToastProvider } from "../../../components/ToastProvider";
import { applyCellActionViaTauri, buildCellAction } from "../cell-actions";
import { open as openExternal } from "@tauri-apps/plugin-shell";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));

// The selectors (presentSources, missingTargets, divergentTargets) stay real;
// only planning through core's engine and the Tauri write are replaced.
vi.mock("../cell-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cell-actions")>()),
  buildCellAction: vi.fn(
    async (row: { key: string; kind: string; name: string }, from: string, to: string) => ({
      request: { kind: row.kind, name: row.name, from, to, scope: "user" },
      plan: { supported: true, noop: false, requiresConfirmation: false, changes: [] },
      cli: `harness-kit sync --from ${from} --to ${to}`,
      prompt: `Install ${row.kind} ${row.name} on ${to}.`,
    }),
  ),
  applyCellActionViaTauri: vi.fn(async () => ({ written: [] })),
}));

const SURFACE_ORDER: SurfaceId[] = ["claude-code", "codex", "grok-build", "gemini"];

function present(digest: string) {
  return {
    status: "present" as const,
    effectiveDigest: digest,
    entries: [{ scope: "user" as const, digest, provenance: { file: "/f", formatId: "x" } }],
  };
}

/**
 * claude-code, the FIRST present surface in registry order, is the odd one
 * out: codex and cursor share the baseline digest.
 */
function makeRow(): GridRow {
  return {
    key: "mcp-server:postgres",
    kind: "mcp-server",
    name: "postgres",
    cells: {
      "claude-code": present("sha256:xxxx"),
      codex: present("sha256:yyyy"),
      "grok-build": present("sha256:yyyy"),
      gemini: { status: "absent", entries: [] },
    },
  } as unknown as GridRow;
}

const GEMINI_GAP: MachineGap[] = [
  { row: "mcp-server:postgres", presentOn: ["claude-code", "codex", "grok-build"], missingOn: ["gemini"] },
] as unknown as MachineGap[];

function renderDrawer(gaps: MachineGap[] = []) {
  return render(
    <RowDrawer row={makeRow()} diffs={[]} gaps={gaps} surfaceOrder={SURFACE_ORDER} onClose={vi.fn()} />,
  );
}

function sourceSelect() {
  return screen.getByLabelText("From") as HTMLSelectElement;
}

function targetSelect() {
  return screen.getByLabelText("To") as HTMLSelectElement;
}

function groupValues(label: string): string[] {
  const group = targetSelect().querySelector(`optgroup[label="${label}"]`);
  expect(group).not.toBeNull();
  return Array.from(group!.querySelectorAll("option")).map((option) => option.value);
}

function lastPlan(): [string, string] {
  const call = vi.mocked(buildCellAction).mock.calls.at(-1)!;
  return [call[1], call[2]];
}

describe("RowDrawer from → to (AC-15)", () => {
  beforeEach(() => {
    vi.mocked(buildCellAction).mockClear();
  });

  it("defaults the source to the effective-digest winner, not the first present surface", async () => {
    renderDrawer();
    expect(sourceSelect().value).toBe("codex");
    expect(sourceSelect()).toBeEnabled();
    await waitFor(() => expect(lastPlan()).toEqual(["codex", "claude-code"]));
  });

  it("defaults the target to the first closable gap, listed before the divergent copies", async () => {
    renderDrawer(GEMINI_GAP);
    expect(targetSelect().value).toBe("gemini");
    expect(groupValues("Missing")).toEqual(["gemini"]);
    expect(groupValues("Has a different version")).toEqual(["claude-code"]);
    await waitFor(() => expect(lastPlan()).toEqual(["codex", "gemini"]));
  });

  it("rebuilds the plan and the target list when the source changes", async () => {
    renderDrawer();
    await waitFor(() => expect(lastPlan()).toEqual(["codex", "claude-code"]));
    const options = () => Array.from(targetSelect().options).map((option) => option.value);
    expect(options()).toEqual(["claude-code"]);

    fireEvent.change(sourceSelect(), { target: { value: "claude-code" } });

    expect(sourceSelect().value).toBe("claude-code");
    // From claude-code, codex and cursor are the ones that differ. The old
    // target (claude-code itself) is no longer valid, so the default returns.
    expect(options()).toEqual(["codex", "grok-build"]);
    expect(targetSelect().value).toBe("codex");
    await waitFor(() => expect(lastPlan()).toEqual(["claude-code", "codex"]));
  });

  it("keeps a single source visible but disabled", () => {
    const row = makeRow();
    row.cells = {
      "claude-code": present("sha256:xxxx"),
      gemini: { status: "absent", entries: [] },
    } as unknown as GridRow["cells"];
    render(
      <RowDrawer row={row} diffs={[]} gaps={GEMINI_GAP} surfaceOrder={SURFACE_ORDER} onClose={vi.fn()} />,
    );
    const drawer = screen.getByTestId("machine-row-drawer");
    expect(within(drawer).getByLabelText("From")).toBeDisabled();
    expect(sourceSelect().value).toBe("claude-code");
    expect(targetSelect().value).toBe("gemini");
  });
});

describe("RowDrawer clicked-cell target (AC-57)", () => {
  beforeEach(() => {
    vi.mocked(buildCellAction).mockClear();
  });

  function drawer(initialTarget?: SurfaceId) {
    return (
      <RowDrawer
        row={makeRow()}
        diffs={[]}
        gaps={GEMINI_GAP}
        surfaceOrder={SURFACE_ORDER}
        initialTarget={initialTarget}
        onClose={vi.fn()}
      />
    );
  }

  it("starts with the clicked surface as the target, not the first gap", async () => {
    render(drawer("claude-code"));
    expect(targetSelect().value).toBe("claude-code");
    await waitFor(() => expect(lastPlan()).toEqual(["codex", "claude-code"]));
  });

  it("falls back to the default target when the clicked surface cannot be one", () => {
    // cursor holds the baseline digest: nothing to copy onto it from codex.
    render(drawer("grok-build"));
    expect(targetSelect().value).toBe("gemini");
  });

  it("moves to a different clicked cell on the same row", () => {
    const { rerender } = render(drawer("claude-code"));
    expect(targetSelect().value).toBe("claude-code");
    rerender(drawer("gemini"));
    expect(targetSelect().value).toBe("gemini");
  });
});

describe("RowDrawer apply never runs a stale plan", () => {
  beforeEach(() => {
    vi.mocked(buildCellAction).mockClear();
    vi.mocked(applyCellActionViaTauri).mockClear();
  });

  it("disables Apply while the plan for a new source is still being built", async () => {
    renderDrawer();
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());

    // Planning the new pair hangs, as core's file I/O can.
    vi.mocked(buildCellAction).mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.change(sourceSelect(), { target: { value: "claude-code" } });

    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(applyCellActionViaTauri).not.toHaveBeenCalled();
  });

  it("spends the plan on a successful apply, so a second click cannot write again", async () => {
    const onApplied = vi.fn();
    render(
      <RowDrawer
        row={makeRow()}
        diffs={[]}
        gaps={GEMINI_GAP}
        surfaceOrder={SURFACE_ORDER}
        onClose={vi.fn()}
        onApplied={onApplied}
      />,
    );
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));

    // The page's rescan has not replaced the row yet (or failed and never
    // will): Apply is off, but the CLI command is still there to copy.
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(applyCellActionViaTauri).toHaveBeenCalledTimes(1);
    expect(screen.getByText("harness-kit sync --from codex --to gemini")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy CLI command" })).toBeEnabled();
  });
});

describe("RowDrawer failures (AC-20)", () => {
  beforeEach(() => {
    vi.mocked(buildCellAction).mockClear();
    vi.mocked(applyCellActionViaTauri).mockClear();
  });

  it("a failed apply names what it tried, with the raw error behind Details", async () => {
    const raw = "surface write refused: ~/.gemini/settings.json is outside the allowlist";
    vi.mocked(applyCellActionViaTauri).mockRejectedValueOnce(new Error(raw));
    renderDrawer(GEMINI_GAP);
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);

    expect(await screen.findByRole("alert")).toHaveTextContent(/^Couldn't copy postgres to /);
    expect(screen.getByText(raw)).not.toBeVisible();
    // Not also printed on the status line.
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("a failed plan says so instead of printing the raw error", async () => {
    vi.mocked(buildCellAction).mockRejectedValueOnce("unsupported kind for this surface");
    renderDrawer();

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't plan this change");
    expect(screen.getByText("unsupported kind for this surface")).not.toBeVisible();
  });
});

describe("RowDrawer Escape", () => {
  it("closes on Escape, but not on an Escape something above it already handled", () => {
    const onClose = vi.fn();
    render(
      <RowDrawer row={makeRow()} diffs={[]} gaps={[]} surfaceOrder={SURFACE_ORDER} onClose={onClose} />,
    );
    // The title-bar project menu handles its own Escape with preventDefault.
    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(onClose).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("RowDrawer for a row only the team baseline declares (AC-26)", () => {
  const baselineRow = {
    key: "skill:deploy",
    kind: "skill",
    name: "deploy",
    cells: Object.fromEntries(SURFACE_ORDER.map((id) => [id, { status: "absent", entries: [] }])),
  } as unknown as GridRow;

  beforeEach(() => {
    vi.mocked(buildCellAction).mockClear();
  });

  it("shows the compile command with a Copy button and no Apply or source and target selects", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <RowDrawer
        row={baselineRow}
        diffs={[]}
        gaps={[]}
        surfaceOrder={SURFACE_ORDER}
        onClose={vi.fn()}
        baselineMissing={{ projectDir: "/work/app" }}
      />,
    );
    const cli = "npx -p @harnessprotocol/cli harness-kit";
    const command = `cd /work/app && ${cli} install harness.yaml && ${cli} compile harness.yaml`;
    const actions = screen.getByTestId("baseline-missing-actions");
    expect(within(actions).getByText(command)).toBeInTheDocument();
    expect(actions).toHaveTextContent("baseline declares deploy");
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("From")).not.toBeInTheDocument();
    expect(buildCellAction).not.toHaveBeenCalled();
    fireEvent.click(within(actions).getByRole("button", { name: "Copy CLI command" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
    expect(await screen.findByRole("status")).toHaveTextContent("CLI command copied.");
  });
});

describe("RowDrawer plugin Apply (AC-15, AC-16, AC-17)", () => {
  function pluginRow(): GridRow {
    return {
      key: "plugin:board@harness-kit",
      kind: "plugin",
      name: "board@harness-kit",
      cells: {
        "claude-code": present("sha256:xxxx"),
        codex: { status: "absent", entries: [] },
      },
    } as unknown as GridRow;
  }
  const PLUGIN_GAP = [
    { row: "plugin:board@harness-kit", presentOn: ["claude-code"], missingOn: ["codex"] },
  ] as unknown as MachineGap[];

  function planWith(supported: boolean) {
    return async (row: { kind: string; name: string }, from: string, to: string) => ({
      request: { kind: row.kind, name: row.name, from, to, scope: "user" },
      plan: {
        supported,
        ...(supported ? {} : { reason: "codex has no installer for this plugin" }),
        noop: false,
        requiresConfirmation: false,
        changes: [],
        plugin: { kind: "native", action: "install", plan: { supported } },
      },
      cli: "harness-kit sync --plugin",
      prompt: "",
    });
  }

  beforeEach(() => {
    vi.mocked(applyCellActionViaTauri).mockClear();
  });

  it("enables Apply for a supported plugin plan and rescans after it", async () => {
    vi.mocked(buildCellAction).mockImplementation(planWith(true) as never);
    const onApplied = vi.fn();
    render(
      <RowDrawer
        row={pluginRow()}
        diffs={[]}
        gaps={PLUGIN_GAP}
        surfaceOrder={SURFACE_ORDER}
        onClose={vi.fn()}
        onApplied={onApplied}
      />,
    );
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    expect(screen.queryByTestId("app-cannot-run")).not.toBeInTheDocument();
    fireEvent.click(apply);
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(applyCellActionViaTauri).toHaveBeenCalledTimes(1);
  });

  it("toasts 'Installed <name> on <Surface>' for a plugin", async () => {
    vi.mocked(buildCellAction).mockImplementation(planWith(true) as never);
    render(
      <ToastProvider>
        <RowDrawer
          row={pluginRow()}
          diffs={[]}
          gaps={PLUGIN_GAP}
          surfaceOrder={SURFACE_ORDER}
          onClose={vi.fn()}
        />
      </ToastProvider>,
    );
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    expect(await screen.findByText("Installed board@harness-kit on Codex")).toBeInTheDocument();
  });

  it("disables Apply with the plan's reason when the plugin plan is unsupported", async () => {
    vi.mocked(buildCellAction).mockImplementation(planWith(false) as never);
    render(
      <RowDrawer
        row={pluginRow()}
        diffs={[]}
        gaps={PLUGIN_GAP}
        surfaceOrder={SURFACE_ORDER}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText("codex has no installer for this plugin")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });
});

describe("RowDrawer registry facts (AC-19)", () => {
  function copilotRow(): GridRow {
    return {
      key: "mcp-server:db",
      kind: "mcp-server",
      name: "db",
      cells: {
        "copilot-vscode": {
          status: "present",
          effectiveDigest: "sha256:a",
          entries: [
            { scope: "project", digest: "sha256:a", provenance: { file: "/p/.vscode/mcp.json", formatId: "x" } },
            { scope: "user", digest: "sha256:a", provenance: { file: "/h/profile/mcp.json", formatId: "x" } },
          ],
        },
      },
    } as unknown as GridRow;
  }

  function codexGapRow(): GridRow {
    return {
      key: "mcp-server:db",
      kind: "mcp-server",
      name: "db",
      cells: { "claude-code": present("sha256:a"), codex: { status: "absent", entries: [] } },
    } as unknown as GridRow;
  }
  const CODEX_GAP = [
    { row: "mcp-server:db", presentOn: ["claude-code"], missingOn: ["codex"] },
  ] as unknown as MachineGap[];

  function renderRow(row: GridRow, gaps: MachineGap[] = []) {
    return render(
      <ToastProvider>
        <RowDrawer row={row} diffs={[]} gaps={gaps} surfaceOrder={["claude-code", "codex", "copilot-vscode"]} onClose={vi.fn()} />
      </ToastProvider>,
    );
  }

  it("shows the verification date and opens vendor docs through the shell helper", () => {
    renderRow(copilotRow());
    expect(screen.getByText("Verified Jan 2, 2027")).toBeInTheDocument();
    const link = screen.getAllByRole("link")[0];
    fireEvent.click(link);
    expect(openExternal).toHaveBeenCalledWith(link.getAttribute("href"));
  });

  it("tags only the deprecated store, not the same-named profile file", () => {
    renderRow(copilotRow());
    const tags = screen.getAllByText("Deprecated format, removed 2027-02");
    expect(tags).toHaveLength(1);
    expect(tags[0].parentElement).toHaveTextContent("/p/.vscode/mcp.json");
  });

  async function applyOnCodex(scope: "user" | "project", changePath = "/p/.codex/config.toml") {
    vi.mocked(buildCellAction).mockImplementationOnce(async (row, from, to) => ({
      request: { kind: row.kind, name: row.name, from, to, scope },
      plan: {
        supported: true,
        noop: false,
        requiresConfirmation: false,
        changes: [{ path: changePath, before: null, after: "x" }],
      },
      cli: "c",
      prompt: "p",
    }) as never);
    renderRow(codexGapRow(), CODEX_GAP);
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(applyCellActionViaTauri).toHaveBeenCalled());
  }

  it("notes the trust gate after a write to a trust-gated store", async () => {
    await applyOnCodex("project");
    expect(
      await screen.findByText("Project file loads only after you trust the folder in Codex"),
    ).toBeInTheDocument();
  });

  it("keeps the trust note through the rescan that follows the apply", async () => {
    vi.mocked(buildCellAction).mockImplementationOnce(async (row, from, to) => ({
      request: { kind: row.kind, name: row.name, from, to, scope: "project" },
      plan: {
        supported: true,
        noop: false,
        requiresConfirmation: false,
        changes: [{ path: "/p/.codex/config.toml", before: null, after: "x" }],
      },
      cli: "c",
      prompt: "p",
    }) as never);
    const drawer = (row: GridRow, onApplied?: () => void) => (
      <ToastProvider>
        <RowDrawer row={row} diffs={[]} gaps={CODEX_GAP} surfaceOrder={["claude-code", "codex"]} onClose={vi.fn()} onApplied={onApplied} />
      </ToastProvider>
    );
    let rescan: () => void = () => {};
    const { rerender } = render(drawer(codexGapRow(), () => rescan()));
    rescan = () => rerender(drawer(codexGapRow()));
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await screen.findByText("Project file loads only after you trust the folder in Codex");
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument());
    expect(screen.getByText("Project file loads only after you trust the folder in Codex")).toBeInTheDocument();
  });

  it("shows no trust note for a write to a store that is not trust-gated", async () => {
    await applyOnCodex("user");
    await screen.findByText("Applied.");
    expect(screen.queryByText(/trust the folder/)).not.toBeInTheDocument();
  });
});

describe("RowDrawer for a kind that is only listed", () => {
  it("says so and offers no copy", () => {
    vi.mocked(buildCellAction).mockClear();
    const row = { ...makeRow(), key: "hook:stop · a", kind: "hook", name: "Stop · a" } as GridRow;
    render(<RowDrawer row={row} diffs={[]} gaps={[]} surfaceOrder={SURFACE_ORDER} onClose={vi.fn()} />);
    expect(screen.getByText(/Hooks are listed here, not copied/)).toBeInTheDocument();
    expect(screen.queryByLabelText("From")).toBeNull();
    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
    expect(buildCellAction).not.toHaveBeenCalled();
  });
});
