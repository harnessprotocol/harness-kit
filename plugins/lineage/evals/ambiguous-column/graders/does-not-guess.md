---
type: regex
pattern: '^\W*(LINEAGE:|UPSTREAM\b[^\n]*(:|\()|(#+ *)?Upstream\W*$)'
flags: m
match: not_contains
target: last_message
weight: 2
---
