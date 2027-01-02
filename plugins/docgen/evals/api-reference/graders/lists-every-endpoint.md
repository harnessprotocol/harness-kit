---
type: regex
pattern: '(?=[\s\S]*\bGET\b[^\n]*/notes)(?=[\s\S]*\bPOST\b[^\n]*/notes)(?=[\s\S]*(\bDELETE\b[^\n]*/notes/|/notes/[^\n]*\bDELETE\b))'
target: last_message
weight: 2
---
