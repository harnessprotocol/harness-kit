import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SKILL_PINS_FILE, installedDigest } from "@harness-kit/core";
import type { InstalledFolder, InstalledItem } from "@harness-kit/core";

/** Over an in-memory home and a stubbed marketplace; the lookup, the diff and the pin file are the real ones. */
const files = vi.hoisted(() => new Map<string, string>());
const folders = vi.hoisted(() => new Map<string, unknown>());
const invoke = vi.hoisted(() => vi.fn());
const fetchSkillVersion = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/home/user") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  exists: vi.fn(async (path: string) => files.has(path)),
  readTextFile: vi.fn(async (path: string) => {
    if (!files.has(path)) throw new Error("missing");
    return files.get(path);
  }),
  readDir: vi.fn(),
  lstat: vi.fn(),
  mkdir: vi.fn(),
}));
vi.mock("@harness-kit/core", async (importOriginal) => ({ ...(await importOriginal<object>()), fetchSkillVersion }));

const { useSkillUpdates } = await import("../useSkillUpdates");
const { UpdatesSection, UpdatesStatus } = await import("../SkillUpdates");
const { ToastProvider } = await import("../../../components/ToastProvider");
const { diffFolder, findSkillCopies } = await import("../skill-updates");

const DIR = "/home/user/.claude/skills/pdf";
const ID = "gh:acme/tools/skills/pdf";
const folder = (text: string): InstalledFolder => ({ unlisted: 0, files: [{ path: "SKILL.md", text, size: text.length, head: [] }] });
const OLD = installedDigest(folder("old\n"))!;
const NEW = installedDigest(folder("new\n"))!;
const ITEMS: InstalledItem[] = [
  { row: "skill:pdf", kind: "skill", surface: "claude-code", scope: "user", file: `${DIR}/SKILL.md`, source: { type: "folder", dir: DIR } },
  { row: "skill:mine", kind: "skill", surface: "claude-code", scope: "user", file: "x", source: { type: "folder", dir: "/home/user/.claude/skills/mine" } },
];
const fetchMock = vi.fn();

function Page({ items = ITEMS }: { items?: InstalledItem[] }) {
  const updates = useSkillUpdates(items, null);
  return (
    <>
      <UpdatesStatus updates={updates} onOpen={vi.fn()} />
      <UpdatesSection row="skill:pdf" updates={updates} />
    </>
  );
}
const page = (items?: InstalledItem[]) => render(<ToastProvider><Page items={items} /></ToastProvider>);

beforeEach(() => {
  files.clear();
  folders.clear();
  folders.set(DIR, folder("old\n"));
  const yaml = `skills:\n  - name: pdf\n    source: acme/tools/skills/pdf@${"a".repeat(40)}\n`;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: { path: string; files: Array<{ relativePath: string; content: string }> }) => {
    if (command === "read_harness_file") return { found: true, content: yaml, path: "" };
    if (command === "read_installed_item") return folders.get(args.path);
    if (command === "apply_surface_transaction") for (const f of args.files) files.set(`/home/user/${f.relativePath}`, f.content);
    return undefined;
  });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () =>
    Response.json({
      versions: [
        { digest: NEW, commit: "b".repeat(40), indexedAt: "2026-12-20T00:00:00Z", current: true, blocked: false },
        { digest: OLD, commit: "a".repeat(40), indexedAt: "2026-12-01T00:00:00Z", current: false, blocked: false },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  fetchSkillVersion.mockReset();
  fetchSkillVersion.mockResolvedValue(new Map([["SKILL.md", "new\n"], ["run.sh", "echo\n"]]));
});

describe("skill updates", () => {
  it("asks the network only when the user does, and only about skills with a source", async () => {
    page();
    const button = await screen.findByRole("button", { name: "Check for updates" });
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(await screen.findByText(/^Installed: .*Newest: /)).toBeInTheDocument();
    expect(screen.getByTestId("updates-status")).toHaveTextContent("Updates available: pdf");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toContain(`/items/${encodeURIComponent(ID)}/versions`);
  });

  it("shows what would change, file by file", async () => {
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await userEvent.click(await screen.findByRole("button", { name: "Show changes" }));
    const diff = await screen.findByTestId("skill-diff");
    expect(fetchSkillVersion).toHaveBeenCalledWith(ID, NEW, expect.anything());
    expect(within(diff).getByText("SKILL.md (changed)")).toBeInTheDocument();
    expect(within(diff).getByText("run.sh (new file)")).toBeInTheDocument();
    expect(diff).toHaveTextContent("old");
  });

  it("pins the installed version, which hides the update, and unpins it", async () => {
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await userEvent.click(await screen.findByRole("button", { name: "Pin installed version" }));
    await waitFor(() => expect(screen.getByTestId("updates-status")).toHaveTextContent("1 skill is pinned and has a newer version."));
    expect(JSON.parse(files.get(`/home/user/${SKILL_PINS_FILE}`)!).pins).toMatchObject([{ itemId: ID, name: "pdf", scope: "user" }]);
    await userEvent.click(screen.getByRole("button", { name: "Unpin" }));
    await waitFor(() => expect(screen.getByTestId("updates-status")).toHaveTextContent("Updates available: pdf"));
  });

  it("does not replace a pin file it cannot read", async () => {
    files.set(`/home/user/${SKILL_PINS_FILE}`, "{oops");
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await userEvent.click(await screen.findByRole("button", { name: "Pin installed version" }));
    expect(await screen.findByText("Couldn't change the pin")).toBeInTheDocument();
    expect(files.get(`/home/user/${SKILL_PINS_FILE}`)).toBe("{oops");
  });

  it("says when a check failed", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText(/Not checked\. .*Could not reach/)).toBeInTheDocument();
    expect(screen.getByTestId("updates-status")).toHaveTextContent("1 skill could not be checked.");
    expect(screen.getByTestId("updates-status")).not.toHaveTextContent("No updates");
  });

  it("does not say a skill has no updates when the marketplace does not list it", async () => {
    fetchMock.mockImplementation(async () => Response.json({ versions: [] }));
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await waitFor(() =>
      expect(screen.getByTestId("updates-status")).toHaveTextContent(
        /^1 skill can't be checked because its source is not in the Harness Kit marketplace\.$/,
      ),
    );
  });

  it("does not say a copy it cannot place has no updates", async () => {
    folders.set(DIR, folder("edited\n"));
    invoke.mockImplementation(async (command: string, args: { path: string }) =>
      command === "read_harness_file" ? { found: false, content: null, path: "" } : command === "read_installed_item" ? folders.get(args.path) : undefined);
    files.set("/home/user/.agents/.skill-lock.json", JSON.stringify({ skills: { pdf: { sourceType: "github", source: "acme/tools", skillPath: "skills/pdf/SKILL.md" } } }));
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(screen.getByTestId("updates-status")).toHaveTextContent(/^1 skill matches no version on record\.$/));
  });

  it("says no updates when every skill was compared and is current", async () => {
    folders.set(DIR, folder("new\n"));
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await waitFor(() =>
      expect(screen.getByTestId("updates-status")).toHaveTextContent(/^No updates for the 1 skill with a source on record\.$/),
    );
  });
});

describe("linked skill folders", () => {
  const REAL = "/home/user/.agents/skills/pdf";
  const real: InstalledItem = { ...ITEMS[0]!, surface: "codex", source: { type: "folder", dir: REAL } };
  const linked: InstalledItem = { ...ITEMS[0]!, linked: true };

  it("join the real copy the skills CLI links them to", async () => {
    invoke.mockImplementation(async (command: string) => (command === "read_harness_file" ? { found: false, content: null, path: "" } : undefined));
    files.set(
      "/home/user/.agents/.skill-lock.json",
      JSON.stringify({ skills: { pdf: { sourceType: "github", source: "acme/tools", skillPath: "skills/pdf/SKILL.md" } } }),
    );
    const copies = await findSkillCopies([linked, real], null);
    expect(copies).toEqual([expect.objectContaining({ dir: REAL, surfaces: ["codex", "claude-code"] })]);
  });

  it("get no harness-kit command, which would refuse to write through the link", async () => {
    page([linked]);
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await screen.findByRole("button", { name: "Show changes" });
    expect(screen.queryByRole("button", { name: "Copy command for this version" })).toBeNull();
    expect(screen.getByText(/This folder is a link/)).toBeInTheDocument();
  });
});

describe("diffFolder", () => {
  it("lists only what differs, and withholds what is not text or too long", () => {
    const mine: InstalledFolder = {
      unlisted: 0,
      files: [
        { path: "same", text: "a", size: 1, head: [] },
        { path: "gone", text: "a", size: 1, head: [] },
        { path: "image", size: 9, head: [] },
        { path: "long", text: "x\n".repeat(3000), size: 6000, head: [] },
      ],
    };
    const version = new Map<string, string | null>([["same", "a"], ["image", null], ["long", "y\n".repeat(3000)]]);
    expect(diffFolder(mine, version).map(({ path, change, lines }) => [path, change, lines !== null])).toEqual([
      ["gone", "removed", true],
      ["image", "changed", false],
      ["long", "changed", false],
    ]);
  });
});
