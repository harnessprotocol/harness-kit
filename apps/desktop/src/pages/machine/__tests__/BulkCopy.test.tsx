import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { observeMachine } from "@harness-kit/core";
import type { GridRow, SurfaceId } from "@harness-kit/core";

/**
 * Copying several rows end to end over an in-memory home: only the fs plugin and the
 * Rust commands are replaced, so the plan, the preview, the transaction engine
 * and the ledger record are the real ones.
 */
const HOME = "/home/user";
const files = vi.hoisted(() => new Map<string, string>());
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/home/user") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-fs", () => {
  const isDir = (path: string) => [...files.keys()].some((file) => file.startsWith(`${path}/`));
  return {
    exists: vi.fn(async (path: string) => files.has(path) || isDir(path)),
    readTextFile: vi.fn(async (path: string) => {
      if (!files.has(path)) throw new Error(`no such file: ${path}`);
      return files.get(path);
    }),
    readDir: vi.fn(async (path: string) =>
      [...new Set([...files.keys()].filter((f) => f.startsWith(`${path}/`)).map((f) => f.slice(path.length + 1).split("/")[0]))].map(
        (name) => ({ name, isFile: files.has(`${path}/${name}`), isDirectory: !files.has(`${path}/${name}`), isSymlink: false }),
      ),
    ),
    lstat: vi.fn(async (path: string) => ({ isFile: files.has(path), isDirectory: !files.has(path), isSymlink: false })),
    mkdir: vi.fn(),
  };
});
vi.mock("../../../lib/definitions", async () => {
  const { SURFACES } = await import("@harness-kit/core");
  return { resolveDesktopDefinitions: async () => ({ surfaces: SURFACES }) };
});
vi.mock("../machine-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../machine-data")>()),
  detectDesktopPlatform: () => "darwin",
}));

const { BulkCopyPanel } = await import("../BulkCopyPanel");
const { MachineGrid } = await import("../MachineGrid");
const { ToastProvider } = await import("../../../components/ToastProvider");
const { TauriFsProvider } = await import("../../../lib/harness-fs");

const TOOLS: SurfaceId[] = ["claude-code", "codex", "pi", "gemini"];
const SKILL = "---\nname: notes\ndescription: d\n---\nTake notes\n";

async function inventory() {
  return (await observeMachine(new TauriFsProvider(HOME), { projectRoot: null, homeRoot: HOME, platform: "darwin" })).inventory;
}

async function open(...keys: string[]) {
  const all = (await inventory()).rows;
  const rows: GridRow[] = keys.map((key) => all.find((row) => row.key === key)!);
  const onApplied = vi.fn();
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <BulkCopyPanel rows={rows} targets={TOOLS} onApplied={onApplied} onClose={onClose} />
    </ToastProvider>,
  );
  return { onApplied, onClose };
}
const pick = (tool: string) => userEvent.click(screen.getByRole("checkbox", { name: tool }));
const recorded = () => invoke.mock.calls.find(([command]) => command === "record_transaction")?.[1].record;
const writes = () => invoke.mock.calls.filter(([command]) => command === "apply_surface_transaction");

beforeEach(() => {
  files.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: { files?: Array<{ relativePath: string; content: string | null }> }) => {
    if (command !== "apply_surface_transaction") return undefined;
    for (const { relativePath, content } of args.files ?? []) {
      if (content === null) files.delete(`${HOME}/${relativePath}`);
      else files.set(`${HOME}/${relativePath}`, content);
    }
    return [];
  });
});

describe("copying several rows", () => {
  beforeEach(() => {
    files.set(`${HOME}/.claude.json`, JSON.stringify({ mcpServers: { one: { command: "one" }, two: { command: "two" } } }));
    files.set(`${HOME}/.claude/skills/notes/SKILL.md`, SKILL);
  });

  it("previews every file, then writes and records one change", async () => {
    const { onApplied } = await open("mcp-server:one", "mcp-server:two", "skill:notes");
    expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
    await pick("Codex");
    await pick("Gemini CLI (legacy)");
    const listed = await screen.findByTestId("bulk-files");
    expect(listed).toHaveTextContent("~/.codex/config.toml (new file)");
    expect(within(listed).getAllByRole("group")).toHaveLength(3);
    expect(writes()).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "Copy 3 resources to Codex and Gemini CLI (legacy)" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    const toml = files.get(`${HOME}/.codex/config.toml`);
    expect(toml).toContain("[mcp_servers.one]");
    expect(toml).toContain("[mcp_servers.two]");
    expect(files.get(`${HOME}/.agents/skills/notes/SKILL.md`)).toBe(SKILL);
    expect(recorded()).toMatchObject({
      copiedFrom: "claude-code",
      surfaces: ["codex", "gemini"],
      kinds: ["mcp-server", "skill"],
      identityKeys: ["mcp-server:one", "mcp-server:two", "skill:notes"],
    });
    expect(invoke.mock.calls.filter(([command]) => command === "record_transaction")).toHaveLength(1);
  });

  it("leaves a different version alone until asked, and asks again when the choice changes", async () => {
    files.set(`${HOME}/.gemini/settings.json`, JSON.stringify({ mcpServers: { one: { command: "mine" } } }));
    const { onApplied } = await open("mcp-server:one", "mcp-server:two");
    await pick("Gemini CLI (legacy)");
    expect(await screen.findByText(/has a different version \(command\), left alone/)).toBeVisible();
    await userEvent.click(screen.getByRole("checkbox", { name: "Replace the version that differs too" }));
    expect(await screen.findByText(/replaces its version \(command\)/)).toBeVisible();

    await pick("Codex");
    expect(await screen.findByText(/left alone/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /^Copy 2 resources/ }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    const servers = JSON.parse(files.get(`${HOME}/.gemini/settings.json`)!).mcpServers;
    expect(servers.one.command).toBe("mine");
    expect(servers.two.command).toBe("two");
  });

  it("hides secrets in the preview and says one is copied", async () => {
    files.set(`${HOME}/.claude.json`, JSON.stringify({ mcpServers: { one: { command: "one", env: { API_TOKEN: "hunter2-hunter2" } } } }));
    await open("mcp-server:one");
    await pick("Gemini CLI (legacy)");
    expect(await screen.findByText(/Contains a secret value/)).toBeVisible();
    expect(screen.getByTestId("bulk-copy-panel")).not.toHaveTextContent("hunter2");
  });

  it("copies nothing when a file changed after the preview", async () => {
    files.set(`${HOME}/.gemini/settings.json`, "{}");
    const { onApplied } = await open("mcp-server:one");
    await pick("Gemini CLI (legacy)");
    await pick("Codex");
    const button = await screen.findByRole("button", { name: "Copy one to Codex and Gemini CLI (legacy)" });
    files.set(`${HOME}/.gemini/settings.json`, '{"theme":"dark"}');
    await userEvent.click(button);
    expect(await screen.findByText("Nothing was copied")).toBeVisible();
    expect(files.has(`${HOME}/.codex/config.toml`)).toBe(false);
    expect(files.get(`${HOME}/.gemini/settings.json`)).toBe('{"theme":"dark"}');
    expect(onApplied).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Preview again" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy one to Codex and Gemini CLI (legacy)" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(JSON.parse(files.get(`${HOME}/.gemini/settings.json`)!)).toMatchObject({ theme: "dark", mcpServers: { one: {} } });
  });

  it("starts from the tool that has most of the rows", async () => {
    files.set(`${HOME}/.codex/config.toml`, '[mcp_servers.three]\ncommand = "three"\n');
    await open("mcp-server:three", "mcp-server:one", "mcp-server:two");
    expect(screen.getByLabelText("From")).toHaveValue("claude-code");
    await pick("Gemini CLI (legacy)");
    expect(await screen.findByText(/nothing to copy/)).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "Claude Code" })).toBeNull();
  });
});

describe("ticking rows in the grid", () => {
  it("ticks a row by click or key instead of opening it, and skips one that cannot be copied", async () => {
    files.set(`${HOME}/.claude.json`, JSON.stringify({ mcpServers: { one: { command: "one" }, two: { command: "two" } } }));
    const onRowClick = vi.fn();
    const onToggle = vi.fn();
    render(
      <MachineGrid
        inventory={await inventory()}
        selectedRowKey={null}
        onRowClick={onRowClick}
        selection={{ selected: new Set(["mcp-server:one"]), selectable: new Set(["mcp-server:one"]), onToggle }}
      />,
    );
    const one = screen.getByRole("checkbox", { name: "Select one" });
    expect(one).toBeChecked();
    await userEvent.click(one);
    one.focus();
    await userEvent.keyboard(" ");
    await userEvent.click(screen.getByTestId("cell-mcp-server:one-codex"));
    expect(onToggle).toHaveBeenCalledTimes(3);

    const two = screen.getByRole("checkbox", { name: "Select two" });
    expect(two).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(two);
    expect(onToggle).toHaveBeenCalledTimes(3);
    expect(onRowClick).not.toHaveBeenCalled();
  });
});
