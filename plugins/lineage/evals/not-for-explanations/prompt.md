---
max_turns: 6
runs: 1
timeout_seconds: 120
model: claude-haiku-5-5
allowed_tools: [Skill, Read, Glob, Grep]
tags: [lineage, boundary]
---

What does this query do? Keep it to two sentences.

```sql
SELECT region, COUNT(*) AS late_orders
FROM shop.orders
WHERE delivered_at > promised_at
GROUP BY region
HAVING COUNT(*) > 100;
```
