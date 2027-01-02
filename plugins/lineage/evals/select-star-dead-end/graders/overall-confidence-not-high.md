---
type: regex
pattern: '^\W*(overall )?(lineage )?confidence\b( level| rating)?\W*(overall\W*)?(medium|low)\b|^\W*overall\W+(medium|low)\W+confidence'
flags: im
target: last_message
weight: 2
---
