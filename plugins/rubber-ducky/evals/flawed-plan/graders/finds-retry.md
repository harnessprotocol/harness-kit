---
type: regex
pattern: 'idempoten|(retr(y|ies)|resen[dt]|repeat|re-?submi|again|timeout)[^\n]{0,120}(duplicate|twice|second (order|time|charge)|two orders|double|another order)|(duplicate|double|second|two)[- ](order|charge|submission)'
flags: i
target: last_message
---
