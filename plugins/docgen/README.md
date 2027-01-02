# docgen

Write or update a README, API reference, architecture overview or changelog from the code itself. `/docgen` matches the style of the documents you already have and keeps the sections you wrote by hand.

## Install

```
/plugin install docgen --marketplace harnessprotocol/harness-kit
```

## Usage

```
/docgen readme
/docgen api src/routes/
/docgen architecture
/docgen changelog v0.2.0..v0.3.0
```

## What it reads, runs and changes

- Shows the document in the conversation first and asks before it writes a file.
- Reads source files, existing docs and, for a changelog, the local `git` history.
- Makes no network requests of its own.

## Requirements

None. `git` is needed for changelogs.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/documentation/docgen)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/docgen)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
