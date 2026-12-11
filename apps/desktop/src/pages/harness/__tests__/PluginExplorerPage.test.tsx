import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import PluginExplorerPage from "../PluginExplorerPage";
import { setConfirmSave } from "../../../lib/preferences";
import { listInstalledPlugins, readPluginFile, readPluginTree } from "../../../lib/tauri";

// Names are exactly what PluginExplorerPage.tsx and hooks/usePluginExplorer.ts import from lib/tauri.
const mockSave = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("../../../lib/tauri", () => ({
  listInstalledPlugins: vi.fn(async () => [
    { name: "demo", version: "1.0.0", source: "/plugins/demo" },
  ]),
  readPluginTree: vi.fn(async () => ({
    name: "demo",
    path: "/plugins/demo",
    kind: "directory",
    children: [
      // plugin.json is critical per lib/criticalFiles.ts
      { name: "plugin.json", path: "/plugins/demo/plugin.json", kind: "file" },
      // run.sh is not critical per lib/criticalFiles.ts, and unlike .md it opens in
      // the editor view (lib/viewModes.ts), so Monaco mounts.
      { name: "run.sh", path: "/plugins/demo/run.sh", kind: "file" },
    ],
  })),
  readPluginFile: vi.fn(async () => "{}"),
  writePluginFile: (...args: unknown[]) => mockSave(...args),
  exportPluginAsZip: vi.fn(),
  exportPluginToFolder: vi.fn(),
  readFileHistory: vi.fn(async () => []),
  pushFileHistory: vi.fn(async () => undefined),
}));

// Mimics @monaco-editor/react rather than replacing MonacoEditor: the library stores
// onMount in a ref at first render and never refreshes it, so whatever the real
// MonacoEditor's Cmd+S action captures at mount is what the "monaco-save" button runs.
vi.mock("@monaco-editor/react", async () => {
  const { useRef, useEffect, useState } = await import("react");
  type Action = { id: string; run: () => void };
  type Props = {
    onMount: (editor: unknown, monaco: unknown) => void;
    onChange: (value: string | undefined) => void;
  };
  return {
    loader: { config: vi.fn() },
    default: ({ onMount, onChange }: Props) => {
      const mountAtFirstRender = useRef(onMount);
      const [actions] = useState<Action[]>([]);
      useEffect(() => {
        const editor = { addAction: (a: Action) => actions.push(a) };
        const monaco = {
          KeyMod: { CtrlCmd: 2048 },
          KeyCode: { KeyS: 49 },
          editor: { setTheme: () => {}, defineTheme: () => {} },
        };
        mountAtFirstRender.current(editor, monaco);
      }, [actions]);
      return (
        <div>
          <button onClick={() => onChange('{"changed":true}')}>edit</button>
          <button onClick={() => actions.find((a) => a.id === "harness-kit-save")?.run()}>
            monaco-save
          </button>
        </div>
      );
    },
  };
});
vi.mock("monaco-editor", () => ({}));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/harness/plugins/demo"]}>
      <Routes>
        <Route path="/harness/plugins/:pluginName" element={<PluginExplorerPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function openAndEditCriticalFile() {
  fireEvent.click(await screen.findByText("plugin.json"));
  fireEvent.click(await screen.findByText("edit"));
}

describe("PluginExplorerPage save path (AC-31)", () => {
  beforeEach(() => {
    mockSave.mockClear();
    setConfirmSave(true);
  });

  it("asks before saving a critical file from the editor's own Cmd+S", async () => {
    renderPage();
    await openAndEditCriticalFile();
    fireEvent.click(screen.getByText("monaco-save"));
    expect(await screen.findByText(/Save changes\?/)).toBeInTheDocument();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("asks before saving a critical file from the toolbar Save button", async () => {
    renderPage();
    await openAndEditCriticalFile();
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Save changes\?/)).toBeInTheDocument();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("asks before saving a critical file from the window's Cmd+S", async () => {
    renderPage();
    await openAndEditCriticalFile();
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    expect(await screen.findByText(/Save changes\?/)).toBeInTheDocument();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("saves a non-critical file once from the editor's own Cmd+S without asking", async () => {
    // The confirm-save preference defaults to on and would show the inline popover
    // even for non-critical files; turn it off so only the critical gate applies.
    setConfirmSave(false);
    renderPage();
    fireEvent.click(await screen.findByText("run.sh"));
    fireEvent.click(await screen.findByText("edit"));
    fireEvent.click(screen.getByText("monaco-save"));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Save changes\?/)).not.toBeInTheDocument();
  });
});

describe("PluginExplorerPage failures (AC-20)", () => {
  beforeEach(() => {
    mockSave.mockReset();
    mockSave.mockResolvedValue(undefined);
    setConfirmSave(false);
  });

  it("says the plugin's files couldn't be read, and Retry reads the tree again", async () => {
    vi.mocked(readPluginTree).mockRejectedValueOnce(new Error("EACCES: /plugins/demo"));
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't read the files in demo");
    expect(screen.getByText("EACCES: /plugins/demo")).not.toBeVisible();
    expect(screen.queryByText("plugin.json")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("plugin.json")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says a file couldn't be read, and Reload reads it again", async () => {
    vi.mocked(readPluginFile).mockRejectedValueOnce(new Error("EISDIR"));
    renderPage();
    fireEvent.click(await screen.findByText("run.sh"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't read run.sh");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(await screen.findByText("edit")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the editor and its edits when a save fails, and Retry save writes them", async () => {
    mockSave.mockRejectedValueOnce(new Error("read-only file system"));
    renderPage();
    fireEvent.click(await screen.findByText("run.sh"));
    fireEvent.click(await screen.findByText("edit"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save run.sh");
    expect(screen.getByText("edit")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(2));
    expect(mockSave).toHaveBeenLastCalledWith("/plugins/demo/run.sh", '{"changed":true}', expect.any(String));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("stays on a file whose auto-save failed when switching away, keeping the edits", async () => {
    mockSave.mockRejectedValueOnce(new Error("read-only file system"));
    vi.mocked(readPluginFile).mockClear();
    renderPage();
    fireEvent.click(await screen.findByText("run.sh"));
    fireEvent.click(await screen.findByText("edit"));
    // Switching files auto-saves the dirty one first; that save fails.
    fireEvent.click(screen.getByText("plugin.json"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save run.sh");
    expect(mockSave).toHaveBeenCalledWith("/plugins/demo/run.sh", '{"changed":true}', expect.any(String));
    expect(vi.mocked(readPluginFile)).not.toHaveBeenCalledWith("/plugins/demo/plugin.json");

    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(2));
    expect(mockSave).toHaveBeenLastCalledWith("/plugins/demo/run.sh", '{"changed":true}', expect.any(String));
  });

  it("offers Discard changes when saves keep failing, and after it the user can switch files", async () => {
    // A read-only plugin dir: every save fails.
    mockSave.mockRejectedValue(new Error("read-only file system"));
    vi.mocked(readPluginFile).mockClear();
    renderPage();
    fireEvent.click(await screen.findByText("run.sh"));
    fireEvent.click(await screen.findByText("edit"));
    expect(screen.getByRole("img", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("plugin.json"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save run.sh");

    // Switching again fails the same way: the user stays on run.sh.
    fireEvent.click(screen.getByText("plugin.json"));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(vi.mocked(readPluginFile)).not.toHaveBeenCalledWith("/plugins/demo/plugin.json");
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save run.sh");

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes" })).not.toBeInTheDocument();
    // The edits are gone: the file is back to what was read.
    expect(screen.queryByTitle("Unsaved changes")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("plugin.json"));
    await waitFor(() =>
      expect(vi.mocked(readPluginFile)).toHaveBeenCalledWith("/plugins/demo/plugin.json"));
    // Nothing left to save, so no third write was tried.
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says the plugin list couldn't be loaded rather than that the plugin is missing", async () => {
    vi.mocked(listInstalledPlugins).mockRejectedValueOnce(new Error("bridge unavailable"));
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your installed plugins");
    expect(screen.queryByText(/not found/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("plugin.json")).toBeInTheDocument();
  });
});
