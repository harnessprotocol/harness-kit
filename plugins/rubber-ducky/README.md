# rubber-ducky

Get a second opinion before you commit to a plan. `/rubber-ducky` sends your plan, design, code or tests to two independent reviewers that run on different Claude models from the one you are using, then combines their findings into blocking, non-blocking and suggested changes.

## Install

```
/plugin install rubber-ducky --marketplace harnessprotocol/harness-kit
```

## Usage

```
/rubber-ducky
/rubber-ducky what edge cases am I missing?
```

## What it reads, runs and changes

- Claude may also start it by itself after planning a larger change or after repeated failures.
- The reviewers are told to read and never edit. Claude checks each blocking finding against the code before acting on it.
- Each run uses two extra Claude agents, which count towards your usage.
- Makes no network requests of its own.

## Requirements

None.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/code-quality/rubber-ducky)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/rubber-ducky)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
