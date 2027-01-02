---
sidebar_position: 10
title: Trust Signals
---

# Trust Signals

Every plugin in the [marketplace](/marketplace) carries a **trust badge** and a
**security panel**. These are not self-reported — they are produced by scanning each
plugin's source at build time, so what you see on a plugin page reflects the code that
actually ships.

## How scanning works

When the marketplace data is generated, the harness-kit security scanner runs over every
plugin directory. It inspects the plugin manifest and every script and skill file
(`hooks/`, `scripts/`, `skills/`, `agents/`) for:

- **External URLs** — network destinations referenced in code or skills.
- **Environment variable access** — especially variables declared `sensitive`.
- **Filesystem access** — broad or sensitive write paths requested in the manifest.
- **Suspicious scripts** and **network access** patterns.

The scan produces a status, a permissions summary, and a list of findings. All of it is
baked into the static marketplace data — there is no server, database, or runtime call.

## What the badge means

| Badge | Scan status | Meaning |
|-------|-------------|---------|
| **Verified** | passed | No warning- or critical-level findings (informational notes may still appear). |
| **Caution** | warnings | One or more warning-level findings worth a glance, such as a secret the plugin reads, a shell command it runs, or a broad filesystem path. |
| **Review** | failed | One or more critical findings — read the security panel before installing. |
| **Unscanned** | not scanned | No scan result available. |

A **Caution** badge is normal and expected for plugins that legitimately reach the network
or write files, for example a plugin that calls an API with your token. The badge
surfaces *what* a plugin can do so you can decide whether that matches what you expect it
to do.

Declaring a sensitive environment variable (such as a `GH_TOKEN`) is recorded as an
**informational** note, not a warning — on its own it does not lower a plugin below
**Verified**. It still appears in the permissions summary so you can see what the plugin
reads.

## The permissions summary

Each plugin page shows the scan date and the finding counts by severity. It also lists
the capabilities the scan inferred:

- **Network access** — whether the plugin reaches the network.
- **File writes** — whether it requests write access, and to which paths.
- **Environment variables** — which variables it reads.
- **External URLs** — destinations it references.
- **Filesystem patterns** — paths declared in its manifest.

## Build-time enforcement

The data generator supports a `--strict` mode that fails the build if any first-party
plugin scans as **failed**. The documentation site runs the generator in strict mode, so
a plugin that introduces a critical finding cannot ship silently.

## The marketplace index

The same scanner runs on every plugin and skill in the [marketplace](/marketplace) index,
once for each new version, and the result is signed.

For an MCP server from the MCP Registry, it reads the npm package at the version the server's
entry names, after checking the download against the hash npm publishes. The package is never
installed or run, and the packages it depends on are not read. Servers are read a few at a
time, most popular first. A server that runs remotely, or comes from another package registry,
is not scanned.

A finding is **critical** only for a pattern that is harmful on its own:

- A secret sent as data: in a request body, a query string or a URL path.
- Credential files (private keys, `.env`, `~/.aws/credentials`) read and sent over the network.
- Code that is decoded and run in one step, such as base64 piped into a shell.
- A script fetched from a bare IP address, plain http or a paste site and piped into a shell.
- A request to write to the root or home directory.

Common patterns that legitimate tools also use are **warnings**: reading a secret, sending
it as an API credential, `eval`, and piping an https installer into a shell. Findings in
test files are informational.

A marketplace card says "Flagged by automated checks" only when the scan found something
critical and no person has reviewed the item yet. A flag alone is not a finding of harm.
Each item's page lists every critical finding and warning, with a link to the file and
line on GitHub. Automated checks find known patterns. They do not certify an item.

Items a person blocks, and MCP servers whose package an advisory database lists as
malware, appear on the [security notices](/marketplace/security) page with the date and
reason. harness-kit will not install a blocked item. A server the MCP Registry removes is
taken off the marketplace, not blocked: most removals are renames.
