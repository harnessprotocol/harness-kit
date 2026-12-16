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

Each archive has one enclosing folder containing the item, including its root SKILL.md or .claude-plugin/plugin.json. The benchmark rejects duplicate archive hashes and duplicate extracted folder digests and reads files through the index archive reader with its size, path and link checks. Use a trusted manifest. Restrict network access on the worker, since third-party rule engines can perform package lookups. Temporary directories and a minimal process environment limit what the command passes to scanners. Use OS isolation for untrusted inputs.

### A first labelled set

[MaliciousSkillBench](https://huggingface.co/datasets/ProtectSkills/MaliciousSkillBench) (CC BY 4.0) has 9,740 labelled skills. Download `primary.parquet`, then build a sample outside the repository:

```sh
uv run --with pyarrow python -I packages/index-service/scripts/benchmark-sample.py /path/to/primary.parquet /path/to/sample --per-label 200
```

The script takes turns across the dataset's sources and writes one `SKILL.md` per case. Read the result with these limits:

- Skill text only. It says nothing about malicious scripts, plugins or MCP packages.
- Many malicious rows were constructed by injecting an attack into a normal skill, and engine authors may have tuned on the same public sources.
- The rows are hostile text. Do not feed them to a model that has tools.

### First results, 2026-12-15

400 cases, 200 per label. Rules engines only, with outbound network blocked.

| Engine | Malicious flagged | Benign flagged |
|---|---|---|
| Kit first pass 592a7867 (critical only) | 6 | 1 |
| Cisco skill-scanner 2.3.3 | 45 | 3 |
| SkillSpector 2.13.9 | 57 | 13 |
| Either external engine | 72 | 16 |

SkillSpector left 10 cases without a verdict and 15 partial. On the 385 cases every engine finished, the two external engines together flag 36% of malicious and 7% of benign skills.

SkillSpector with a model (`claude-sonnet-5-5`, tools off) was then tried on skills no engine flagged. It was stopped early to limit cost: of 4 malicious skills it flagged 2, at 4 to 7 calls each. No benign case was run, so this says nothing yet about false alarms.

## Draw a weekly sample

For the separate passed cohort, freeze a pool with one row per distinct indexed folder digest. Filter to the current first-pass status `passed`, set `firstPass` to `passed` and use `label: "unlabelled"`. Preserve the pool alongside its archives. Choose the seed and size before inspecting the outcomes. For example, to select 25 cases without replacement from at least 25 candidates, run

```sh
pnpm --filter @harness-kit/index-service --silent benchmark /path/to/passed.json "$(git rev-parse HEAD)" 2026-W51 25 > weekly.json
```

Selection orders the SHA-256 hashes of the seed, a zero byte and each compressed digest. Reuse the same frozen files and seed to repeat the draw. Record the pool snapshot and keep the report, including its selection counts. The command trusts the supplied index status and reruns the scanners on the selected bytes. It does not fetch the pool, schedule jobs, change listings or assign labels. Report new high or critical hits separately for human review.

## Read the results

The Kit threshold is a critical finding. External engines count high or critical findings. The two union rows count a case once if any member detects it. The report includes engine versions, per-sample outcomes and counts. It omits file contents and raw findings.

- An observed hit counts, including a hit on a partially scanned input. A partial negative or missing report leaves the verdict unknown unless another member of the union hit. The recursive scanner only reads skill folders in plugins. Its negative plugin reports are always incomplete.
- `unknown` and `partialByLabel` break down these counts by class. They can overlap. Unlabelled cases contribute to volumes only.
- Recall is TP / (TP + FN). False-positive rate is FP / (FP + TN). A missing class or an unknown verdict in that class makes the point estimate null. Bounds divide observed hits and hits plus unknowns by the entire labelled class. These are worst and best case limits, not statistical confidence intervals.
- `paired` repeats the comparison on just the cases every engine completed fully. Check its size and class balance before comparing engines. This subset can have different characteristics from the full sample.
- Exit 0 means every engine returned a readable report for every case. Always inspect partial coverage. Exit 2 preserves a report with missing or invalid results. Only exit 1 with a valid threshold hit can contribute a nonzero-exit verdict. Invalid input, digest or extraction errors abort the run.

Keep the benchmark separate from public labels. The nine archived review candidates from the initial trial were selected for critical flags, so they measure disagreement on that set only. They cannot establish general false-positive rates or recall. Confirm the mapping and labels with reviewers and add an independently labelled positive set before selecting an engine or setting a production threshold.

Run the offline regression cases with `pnpm --filter @harness-kit/index-service exec vitest run __tests__/benchmark.test.ts`. They use generated archives and injected external engine responses. No test calls a model, contacts GitHub or executes files from the samples.
