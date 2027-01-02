# iterm-notify

Know when Claude Code needs you. On macOS with iTerm2, a small hook script sends a desktop notification, bounces the Dock icon and sets a tab badge when Claude is waiting, then clears the badge when the task is done. Clicking the notification brings back the right window.

## Install

```
/plugin install iterm-notify --marketplace harnessprotocol/harness-kit
```

## Usage

There is no command to type. Add the two hooks from the [setup steps](https://harnesskit.ai/docs/plugins/productivity/iterm-notify) to your Claude Code settings, and notifications start with your next session.

## What it reads, runs and changes

- Does nothing until you add the hooks to your own Claude Code settings.
- Reads the notification text from Claude Code and an optional label file, `~/.claude/iterm-badge-label.txt`.
- Controls iTerm2 through AppleScript. Makes no network requests.

## Requirements

macOS, iTerm2, `terminal-notifier` and `jq`.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/productivity/iterm-notify)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/iterm-notify)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
