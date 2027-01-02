---
title: Skill sources
---

# Skill sources

_Coming in the next desktop release. It is not in 0.22.0._

Skill sources is a page under Marketplace in the desktop app. Add a Git repository there
to read its skills, install the ones you want, and see which ones are new later.

## Add a repository

Enter an `https://` address, or `owner/repo` for GitHub, and select **Add**. To follow a
branch or tag other than the default branch, name it in **Branch or tag**. Any Git host
works, and you need `git` installed. You can cancel a download while it runs.

The app lists every folder that holds a `SKILL.md`. Identical copies of a skill are listed
once, and `node_modules` is skipped. With nine or more skills, a search field looks
through names, folders and descriptions.

### Private repositories

The app first tries without any sign-in. If that fails, your computer asks whether Git may
use the sign-in it already has for that address. The app remembers a yes until you remove
the repository. Leave user names, passwords and tokens out of the address.

## See what is new

Skills that are there when you add a repository are not marked. Later, select **Check for
new skills** to download each repository's newest commit:

- **New**: added since you last looked.
- **Changed**: its files changed since you last looked.

Both marks stay until you open the skill or select **Mark all as seen**. The app contacts
a repository's host only when you select **Add** or **Check for new skills**.

## Read and install skills

Select a skill to see its files and the result of a
[security scan](/docs/concepts/trust-signals), which runs on your machine. No findings
does not mean a skill is safe, so read it first. Critical findings need an extra yes.

Then choose your tools and select **Install**. To install several at once, select **Select
several** first. The app copies the files you reviewed into each tool's skills folder in
your home folder.

- If a tool already has something else under that name, it stays unless you choose to
  replace it. You see what changes. Files only your copy has are kept.
- Files over 1 MB, files that are not text, links and hidden files are not installed. The
  app names each one.
- New scripts are installed without their executable bit.
- A `policy` in your `~/.harness/harness.yaml` that denies or allows skill sources applies
  here too. If that file can't be read, nothing is installed.
- Everything you install together is one change. Undo it in **Settings › Activity**.

## Keep installed skills up to date

A skill you installed here shows where it is installed, and one of these:

- **Installed**: your copies match the repository.
- **Update available**: the repository has a newer version. **Review the update** shows
  what changes in each file before you select **Update**. It overwrites edits you made to
  those files, and removes files the skill no longer has.
- **Your copy differs**: the repository has not changed, but your copy has, such as after
  an edit or an Undo.

If a repository no longer holds a skill you installed from it, the page says so. Your copy
stays.

## What is kept on your machine

Your list is in `~/.harness/skill-sources.json`, and downloads are in
`~/.harness/cache/sources`. A download is limited to 500 MB and three minutes. Nothing in
it is checked out or run. **Remove** deletes the repository's download and keeps the
skills you installed, but the app no longer shows updates for them.
