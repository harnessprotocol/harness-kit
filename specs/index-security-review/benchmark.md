# Rules benchmark

Run this command from the repository root on an isolated worker. It needs Node 24+, the locked workspace dependencies, and the two rule engines on PATH. The reference run used SkillSpector 2.13.9 and skill-scanner 2.3.3. No model provider, cloud account, index connection or signing key is required.

```sh
pnpm --filter '@harness-kit/core...' build
pnpm --filter @harness-kit/index-service --silent benchmark /path/to/manifest.json "$(git rev-parse HEAD)" > report.json
```

## Build the sample

Keep the archives and reports outside the repository. Use an independent human label for each sample. Include both skills and plugins, ordinary tools, difficult benign examples and independently confirmed malicious cases. Set uncertain cases to `unlabelled`. Keep random samples separate from the set selected because a rule already fired.

The JSON manifest is a nonempty array of objects with these fields.

| Field | Meaning |
| --- | --- |
| `id` | Unique, non-sensitive case identifier |
| `kind` | `skill` or `plugin` |
| `label` | `benign`, `malicious` or `unlabelled` |
| `archive` | Local filename such as `case-01.tar.gz` next to the manifest |
| `sha256` | Lowercase SHA-256 of the compressed archive bytes |

Each archive has one enclosing folder containing the item, including its root SKILL.md or .claude-plugin/plugin.json. The benchmark rejects duplicate archive hashes and reads files through the index archive reader with its size, path and link checks. Use a trusted manifest. Restrict network access on the worker, since third-party rule engines can perform package lookups. Temporary directories and a minimal process environment limit what the command passes to scanners. Use OS isolation for untrusted inputs.

## Read the results

The Kit threshold is a critical finding. External engines count high or critical findings. The two union rows count a case once if any member detects it. The report includes engine versions, per-sample outcomes and counts. It omits file contents and raw findings.

- Recall is TP / (TP + FN). False-positive rate is FP / (FP + TN). A zero denominator yields null.
- An unavailable result is excluded from that engine's confusion matrix. A union without a hit and with any unavailable member remains unavailable. Unlabelled examples contribute to volumes only.
- Partial reports contribute observed verdicts and are counted separately. The recursive skill scanner sees only skill folders in plugins. A plugin with no scanned skills has no verdict from that engine.
- Exit 0 means every engine returned a readable verdict for every case. Exit 2 preserves a report with unavailable results. Invalid input, digest or extraction errors abort the run.

Keep the benchmark separate from public labels. The nine archived review candidates from the initial trial were selected for critical flags, so they measure disagreement on that set only. They cannot establish general false-positive rates or recall. Confirm the mapping and labels with reviewers and add an independently labelled positive set before selecting an engine or setting a production threshold.

Run the offline regression cases with `pnpm --filter @harness-kit/index-service exec vitest run __tests__/benchmark.test.ts`. They use generated archives and injected external engine responses. No test calls a model, contacts GitHub or executes files from the samples.
