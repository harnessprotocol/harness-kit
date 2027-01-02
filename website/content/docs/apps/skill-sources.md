---
title: Skill sources
---

# Skill sources

_Coming in the next desktop release. It is not in 0.22.0._

Skill sources is a page under Marketplace in the desktop app. Add a Git repository there
to read its skills, install the ones you want, and see which ones are new later.

## Add a repository

Enter an `https://` address, or `owner/repo` for GitHub, and select **Add**. Any Git host
works, and you need `git` installed. For a private repository, git uses the sign-in it
already has. Leave user names, passwords and tokens out of the address.

The app lists every folder in the repository's default branch that holds a `SKILL.md`.
Identical copies of a skill are listed once, and `node_modules` is skipped.

## See what is new

Skills that are there when you add a repository are not marked. Later, select **Check for
new skills** to download each repository's newest commit. A skill added since you last
looked shows **New** until you open it or select **Mark all as seen**.

The app contacts the repository's host only when you select **Add** or **Check for new
skills**.

## Read and install a skill

Select a skill to see its files and the result of a
[security scan](/docs/concepts/trust-signals), which runs on your machine. No findings
does not mean a skill is safe, so read it first. A skill with critical findings needs an
extra yes.

Then choose your tools and select **Install**. The app copies the files you reviewed into
each tool's skills folder in your home folder.

- If a tool already has a different skill with that name, it stays unless you choose to
  replace it. You see what changes. Files only your copy has are kept.
- Files over 1 MB, files that are not text, links and hidden files are not installed. The
  app names each one.
- Scripts are installed without their executable bit.
- A `policy` in your `~/.harness/harness.yaml` that denies or allows skill sources applies
  here too. If that file can't be read, nothing is installed.
- The whole install is one change. Undo it in **Settings › Activity**.

To update an installed skill, check the repository again and open the skill. If it
changed, the app says your copy differs and can replace it.

## What is kept on your machine

Your list is in `~/.harness/skill-sources.json`, and downloads are in
`~/.harness/cache/sources`. A download is limited to 500 MB and three minutes. Nothing in
it is checked out or run. **Remove** deletes the repository's download and keeps the
skills you installed.
