# iterm-notify

macOS desktop notifications and iTerm2 badge management for Claude Code lifecycle events.

## What it does

| Event | Action |
|-------|--------|
| `Notification` (needs attention) | Bounces dock, sets iTerm2 badge, sends macOS notification |
| `Stop` (task complete) | Clears iTerm2 badge |

The badge reads `<topic> ⚡` if you have a topic file configured, or just `⚡` otherwise.

Clicking the macOS notification focuses the iTerm2 window where Claude is running.

## Prerequisites

- macOS with [iTerm2](https://iterm2.com)
- `terminal-notifier`: `brew install terminal-notifier`
- `jq`: `brew install jq`

## Install

```
/plugin install iterm-notify@harness-kit
```

## Setup

Nothing to wire. The plugin's hooks load when it is installed, and run only inside iTerm2.

If you added `notify.sh` to `~/.claude/settings.json` by hand for an earlier version, remove it, or you will get each notification twice.

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `HARNESS_BADGE_LABEL_FILE` | `~/.claude/iterm-badge-label.txt` | Path to a file whose contents label the badge. Write your current project name here to get `myproject ⚡` instead of just `⚡`. |

### Setting the badge label

```bash
echo "my-project" > ~/.claude/iterm-badge-label.txt
```

Clear it:

```bash
echo "" > ~/.claude/iterm-badge-label.txt
```
