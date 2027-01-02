# lineage

Find out where a column really comes from. `/lineage` traces one column through SQL views, Kafka topics, Spark jobs, JDBC writes and ORM mappings, upstream and downstream, using only the code in your repository. Each hop has a file reference and a confidence rating, so you know which ones to check by hand.

## Install

```
/plugin install lineage --marketplace harnessprotocol/harness-kit
```

## Usage

```
/lineage orders.total_amount
/lineage reporting.daily_summary.total_amount
/lineage customer_id in reporting.daily_summary
```

## What it reads, runs and changes

- Reads source files only. It never connects to a database, a Kafka cluster or a schema registry.
- Writes one diagram, `lineage-<column>.svg`, with no external dependencies.
- Makes no network requests of its own.

## Requirements

None.

## More

- [Full documentation](https://harnesskit.ai/docs/plugins/data-engineering/lineage)
- [Source and issues](https://github.com/harnessprotocol/harness-kit/tree/main/plugins/lineage)

Part of the [harness-kit](https://github.com/harnessprotocol/harness-kit) marketplace. Apache-2.0.
