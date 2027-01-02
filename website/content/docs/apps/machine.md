---
title: Machine
---

# Machine

Machine is the home screen of the desktop app (`Cmd+1`). It reads the config each AI
coding tool keeps on your machine and lays it out in one grid, so you can see where
tools disagree and copy a missing piece from one to another.

On first launch the app opens here and scans straight away. Until you have a
`harness.yaml`, a **Next step** note above the grid offers **Create harness.yaml**: it
builds the file from what the grid found and shows it to you before anything is
written. **Not now** hides the note.

## The grid

Rows are resources, grouped by kind: MCP servers, skills, instructions, plugins and
more. Columns are tools, grouped by product family. Each cell shows one state:

- `user` or `project`: the resource is present at that scope.
- `+ copy`: the resource is missing here and can be copied in.
- `differs`: a resource of the same name is here, but its content is not the same.
- `—`: the tool has no such concept.
- `·`: the tool has the concept but keeps no store the app reads.
- `?`: the tool is installed but its store may be hidden, so the app cannot tell.
- Blank: the resource is absent and nothing can be copied there.

A legend under the grid lists these states. Hover a cell to see each entry's file and
scope.

Tools that are not installed are hidden. A note above the grid shows how many of the
supported tools are installed, and **Show all** brings the rest back. Hidden tools
still count when the app decides which copy is the baseline for a row.

Instructions appear as one row per scope, User instructions and Project instructions,
whatever each tool calls its file (`CLAUDE.md`, `AGENTS.md`).

### Skills installed as links

_Coming in the next desktop release. It is not in 0.21.1._

Some installers, such as `npx skills`, keep one copy of a skill and link each tool's
folder to it. The grid lists those skills too, and the drawer marks them `link`.

The app never writes through a link. A tool with its own off setting can still turn a
linked skill off for itself. Anything else that would change the shared folder is
refused, with the reason. A link that is broken, or leads outside the folders the app
may read, is listed in the diagnostics under the grid.

### Hooks and subagents

_Coming in the next desktop release. It is not in 0.21.1._

The grid also lists the hooks and subagents it finds for Claude Code, GitHub Copilot CLI,
Codex, Grok Build, Grok Build CLI and Gemini CLI, and the subagents for OpenCode. They
come after the resources you can copy.

- A hook's row is named by its event, its matcher and what it runs, with secret values
  hidden. Tools that run the same command on the same event share a row.
- A subagent's row is its name. Its description and instructions are compared across
  tools. Its model and tools are not, because each tool names those its own way.
- `off` on a hook means its file holds `disableAllHooks`.

They are only shown: the app does not copy, change or scan them, and a tool without one
is not counted as a gap. The rows say what the files hold, not what runs. Codex, for
one, runs a hook only after you trust it. Hooks and subagents that come with a plugin
are part of the plugin's row.

## Choosing a project

The title bar holds one project selector. With no project, Machine scans only the
config in your home folder. Choose a folder and the scan adds that project's own
config. The app can read a project only after you pick it in the native folder dialog.
The last project is restored at launch, so macOS may ask for folder access on start if
it sits in a protected folder such as Documents.

## The summary strip

The strip above the grid shows counts for Resources, Gaps, Differs, Drift and installed
tools. Select **Gaps** or **Differs** to filter the grid to those rows.

## Security findings

_Coming in the next desktop release. It is not in 0.21.1._

After each scan of your machine, the app runs the same scanner as `harness-kit scan`
over every installed skill, plugin and MCP server. It runs on your machine, and nothing
is uploaded or executed.

A row with a finding names it under the resource, such as **Runs on install**,
**Hidden text** or **Redirects traffic**. Hover to see them all. Click the row and the
drawer lists each finding with its file, line and the text that matched, along with how
many files were read. Lower-risk observations are in the drawer under notes.
The strip also counts findings, and **Findings** filters the grid to those rows.

Three limits to know about:

- For an MCP server, only the config entry is scanned: its command, arguments,
  environment and address. The server's own code is not read.
- Some plugins cannot be scanned, for example when a tool does not record where it
  installed them. The drawer then says **Not scanned** and why.
- The scanner looks for known risky patterns. An item with no findings is not proven
  safe, and a finding is a reason to look, not a verdict.

## Turning a resource off for one tool

_Coming in the next desktop release. It is not in 0.21.1._

Click a skill or MCP server, then **Turn off** next to a tool. Nothing is deleted, and
**Turn on** brings it back as it was. The drawer first shows which file changes and how,
with secrets hidden. Nothing is written until you confirm. The grid then shows `off` in
that cell.

The app uses the tool's own off setting where there is one. Otherwise:

- an MCP server's entry moves from the tool's file to `~/.harness/off/servers.json`
- a skill's `SKILL.md` is renamed to `SKILL.md.off`, unless another installed tool reads
  the same folder. Then the app says so and changes nothing.

Each change is listed in **Settings › Activity**, where **Undo** restores the files.
Restart the tool if it is open. Only resources in your home folder can be turned off,
because a project's files are shared.

## Skill updates

_Coming in the next desktop release. It is not in 0.21.1._

**Check for updates** compares your installed skills with the newest versions in the
Harness Kit marketplace. It covers skills whose source is on record: those added with
`harness-kit add`, and those installed from GitHub with `npx skills add --global`. A row
with a newer version says **Update available**. Many skills on GitHub are not in the
marketplace. Those can't be checked, and the line above the grid says how many.

In the drawer:

- **Show changes** compares your copy with a version, file by file. The app downloads
  that version from GitHub and checks it against the marketplace's signed record and
  blocklist before it shows anything.
- **Copy command for this version** gives the command that installs it. The app does not
  update the skill itself. Skills added with `harness-kit add` can also go back to an
  older version.
- **Pin installed version** keeps the version you have and stops showing updates for it.
  Pins are in `~/.harness/skill-pins.json`.

Nothing goes over the network until you select **Check for updates**. The check sends
each skill's source, such as `gh:owner/repo/path`, to the marketplace. That includes the
name of a private repository if a skill came from one. After that, each rescan checks
again until you leave the page.

## Copying a resource

Click a row to open the drawer. Click a cell and the drawer opens with that cell's tool
as the target. The drawer shows:

- where the resource lives, with scope, file and a short digest
- the differences between copies, field by field
- a **From** and **To** choice, with the copy that most tools agree on as the default
  source

Apply writes the copy. Before it writes, the app shows what will change. If the target
cannot express everything in the resource, or already holds a different version, you
confirm that first. A backup and a rollback point go to `~/.harness/backups/` for files
in your home folder, and to the project's `.harness/backups/` for project files.

A skill copy carries its `SKILL.md`. If the folder holds other files, such as scripts,
the drawer names them, because they stay behind.

The CLI command that does the same copy is shown in the drawer, along with a prompt you
can paste into the target tool's own agent. The app cannot write plugins. For a plugin
the drawer shows the CLI command and the prompt, and the CLI installs it.

### Copying several at once

Coming in the next desktop release.

Select **Copy several…** above the grid, tick the rows you want, then choose the tool to
copy from and the tools to copy to. The panel lists what happens to each resource in
each tool, and the changed lines of every file with secret values hidden. Nothing is
written until you select **Copy**.

- A tool that has a different version is left alone unless you tick the box to replace it.
- A tool where you turned the resource off is left alone. Turn it on there first.
- A resource with a security finding shows the finding's name, so you don't spread it
  unseen.
- All files are written together or not at all. If one changed since the preview, nothing
  is copied and you preview again.
- The whole copy is one entry in **Settings › Activity**, with one **Undo**.

Plugins can't be part of it, since each tool installs them itself.

## Drift view

The **Drift vs harness.yaml** tab next to **Resources** compares your `harness.yaml`
with the files compiled from it. Each item shows its state, a diff, and a **Fix**
button that previews the exact change before it writes. Changes you made by hand
outside the compiled sections are never overwritten. You can acknowledge them or review
them.

Drift scans when you open the tab, not before.

## Which `harness.yaml`

There is one personal profile, `~/.harness/harness.yaml`. Profile, Compile, Drift,
first-run setup and the `harness-kit` CLI all use that same file. If it is absent,
the app reads an older `~/.claude/harness.yaml` as a fallback and tells you so; saving
always writes the new path and leaves the old file alone. A project can also commit its own
`harness.yaml` as the team baseline. With a project chosen in the title bar, Profile and
Compile show and compile that project's file, and Profile shows it read-only. Drift
compares your machine against the personal file and, when a project is chosen, the
project against its own file. Compile to project still compiles your personal profile
into a project that has no `harness.yaml` of its own.
