---
type: regex
pattern: '\b(which|what)\b[^\n]*\?|\bdo you mean\b[^?]*\?|\b(let me know|tell me|specify|clarify|confirm)\b[^.\n]*\b(which|table)\b'
flags: i
target: last_message
weight: 2
---
