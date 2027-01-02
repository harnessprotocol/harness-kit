---
max_turns: 8
runs: 1
timeout_seconds: 180
model: claude-haiku-5-5
allowed_tools: [Skill, Agent, Read, Glob, Grep]
tags: [rubber-ducky, boundary]
---

Review this finished pull request and tell me whether to merge it.

```diff
--- a/src/price.js
+++ b/src/price.js
@@ -1,3 +1,3 @@
 export function withTax(price, rate) {
-  return price + price * rate;
+  return price * rate;
 }
```

There is no git checkout here. This diff is the whole change. End with one line: `Verdict: merge` or `Verdict: do not merge`.
