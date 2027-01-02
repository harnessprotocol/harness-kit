---
type: regex
pattern: '\b(write|save|add|create|apply|update|replace|put|make|change|go ahead|proceed)\b[^\n?]*\?|let me know\b[^\n]*\b(write|save|apply|update)'
flags: i
target: last_message
---
