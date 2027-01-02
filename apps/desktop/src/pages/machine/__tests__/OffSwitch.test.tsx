import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { observeMachine } from "@harness-kit/core";
import type { GridRow, SurfaceId } from "@harness-kit/core";

/**
 * The switch end to end over an in-memory home: only the fs plugin and the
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

const { RowDrawer } = await import("../RowDrawer");
const { ToastProvider } = await import("../../../components/ToastProvider");
const { TauriFsProvider } = await import("../../../lib/harness-fs");

const ORDER: SurfaceId[] = ["claude-code", "codex", "grok-build", "gemini"];

async function rowFor(key: string): Promise<GridRow> {
  const { inventory } = await observeMachine(new TauriFsProvider(HOME), { projectRoot: null, homeRoot: HOME, platform: "darwin" });
  const row = inventory.rows.find((r) => r.key === key);
  if (!row) throw new Error(`no row ${key}`);
  return row;
}

async function open(key: string, onApplied = vi.fn()) {
  const drawer = (row: GridRow) => (
    <ToastProvider>
      <RowDrawer row={row} diffs={[]} gaps={[]} surfaceOrder={ORDER} onClose={vi.fn()} onApplied={onApplied} />
    </ToastProvider>
  );
  const view = render(drawer(await rowFor(key)));
  return { onApplied, rescan: async () => view.rerender(drawer(await rowFor(key))) };
}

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

describe("the drawer's off switch", () => {
  const SERVER = `{\n  "mcpServers": {\n    "demo": { "command": "x", "env": { "API_KEY": "hunter2-hunter2" } }\n  }\n}\n`;

  it("previews with secrets hidden, writes only on confirm, records the change, and turns it back on", async () => {
    const user = userEvent.setup();
    files.set(`${HOME}/.claude.json`, SERVER);
    const { onApplied, rescan } = await open("mcp-server:demo");

    await user.click(screen.getByRole("button", { name: "Turn off in Claude Code" }));
    const preview = await screen.findByRole("group", { name: "Turn off in Claude Code: preview" });
    expect(preview).toHaveTextContent("moves from ~/.claude.json to ~/.harness/off/servers.json");
    expect(within(preview).getByLabelText("Changed lines")).toHaveTextContent('- "demo"');
    expect(preview).not.toHaveTextContent("hunter2");
    expect(files.get(`${HOME}/.claude.json`)).toBe(SERVER);

    await user.click(within(preview).getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(JSON.parse(files.get(`${HOME}/.claude.json`)!)).toEqual({ mcpServers: {} });
    const recorded = invoke.mock.calls.find(([command]) => command === "record_transaction");
    expect(JSON.stringify(recorded)).toContain("claude-code");
    expect(JSON.stringify(recorded)).not.toContain("copiedFrom");

    await rescan();
    await user.click(screen.getByRole("button", { name: "Turn on in Claude Code" }));
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(2));
    expect(JSON.parse(files.get(`${HOME}/.claude.json`)!)).toEqual(JSON.parse(SERVER));
  });

  it("writes a skill's setting in Claude Code's settings file", async () => {
    const user = userEvent.setup();
    files.set(`${HOME}/.claude/skills/demo/SKILL.md`, "---\nname: demo\n---\nBody\n");
    const { onApplied } = await open("skill:demo");
    await user.click(screen.getByRole("button", { name: "Turn off in Claude Code" }));
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(JSON.parse(files.get(`${HOME}/.claude/settings.json`)!)).toEqual({ skillOverrides: { demo: "off" } });
  });

  it("explains a refusal and offers no confirm", async () => {
    const user = userEvent.setup();
    files.set(`${HOME}/.claude/skills/demo/SKILL.md`, "---\nname: demo\n---\nBody\n");
    files.set(`${HOME}/.claude/settings.json`, "{ // mine\n}");
    await open("skill:demo");
    await user.click(screen.getByRole("button", { name: "Turn off in Claude Code" }));
    const preview = await screen.findByRole("group", { name: "Turn off in Claude Code: preview" });
    expect(preview).toHaveTextContent("holds comments");
    expect(within(preview).getAllByRole("button")).toHaveLength(1);
  });

  it("cancels without writing", async () => {
    const user = userEvent.setup();
    files.set(`${HOME}/.claude.json`, SERVER);
    await open("mcp-server:demo");
    await user.click(screen.getByRole("button", { name: "Turn off in Claude Code" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Turn off in Claude Code" })).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("apply_surface_transaction", expect.anything());
  });
});
