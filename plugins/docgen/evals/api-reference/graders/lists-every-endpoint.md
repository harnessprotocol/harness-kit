---
type: regex
pattern: '(?=[\s\S]*(\bGET\b[^\n]*/notes|/notes[^\n]*\bGET\b))(?=[\s\S]*(\bPOST\b[^\n]*/notes|/notes[^\n]*\bPOST\b))(?=[\s\S]*(\bDELETE\b[^\n]*/notes/|/notes/[^\n]*\bDELETE\b))'
target: last_message
weight: 2
---
