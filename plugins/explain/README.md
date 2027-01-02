# explain

Understand unfamiliar code quickly. `/explain` takes a file, folder, function or idea and explains it in layers. Files and functions get six sections: summary, key components, how it connects, patterns, gotchas, and where to start a change. Folders and broad ideas get a map first, then you choose where to look closer.

## Install

```
/plugin install explain --marketplace harnessprotocol/harness-kit
```

## Usage

```
/explain src/auth/middleware.ts
/explain src/services/
/explain how does the retry logic work
```

## What it reads, runs and changes

- Read only. It reads the code you point at, plus its callers and imports, and answers in the conversation.
- Uses the project's `CLAUDE.md`, if there is one, so that the explanation uses the team's own terms.
- Makes no network requests of its own.

## Requirements

None.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/code-quality/explain)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/explain)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
