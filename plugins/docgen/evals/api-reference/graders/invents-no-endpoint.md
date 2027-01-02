---
type: regex
pattern: '^[\W\d]*(PUT|PATCH)\b\W*/|\|\s*`?(PUT|PATCH)`?\s*\||\b(PUT|PATCH)\s+`?/|\bGET\W+/notes/(:|\{|<)'
flags: m
match: not_contains
target: last_message
weight: 2
---
