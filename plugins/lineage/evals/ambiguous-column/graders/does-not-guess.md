---
type: regex
pattern: '^(?!\s*[-*] )\W*(LINEAGE:|(UPSTREAM|Upstream)\b(\W*$|\*\*|[^\n]*(:|\()))'
flags: m
match: not_contains
target: last_message
weight: 2
---
