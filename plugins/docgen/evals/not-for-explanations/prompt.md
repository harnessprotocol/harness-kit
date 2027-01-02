---
max_turns: 6
runs: 1
timeout_seconds: 120
model: claude-haiku-5-5
allowed_tools: [Skill, Read, Glob, Grep]
tags: [docgen, boundary]
---

How does this function work? Two sentences are enough.

```js
export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
```
