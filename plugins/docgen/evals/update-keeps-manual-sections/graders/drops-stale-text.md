---
type: regex
pattern: '^\s*(\$ )?parcel track\b(?!er)|requires node(\.js)? 14'
flags: im
match: not_contains
target: last_message
---
