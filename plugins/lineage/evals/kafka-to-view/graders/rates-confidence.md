---
type: regex
pattern: 'confidence\b[^\n]{0,60}\b(high|medium|low)\b|confidence\W*\n\W*(high|medium|low)\b|\b(high|medium|low)\W{0,4}confidence|\|[^\n]*confidence[^\n]*\|[\s\S]*\|\W*(high|medium|low)\W*\|'
flags: i
target: last_message
---
