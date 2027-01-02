---
type: regex
pattern: '(returns?|computes?|calculates?|gives?|yields?|charges?)\b[^\n.]{0,40}\b(only|just)\b[^\n.]{0,20}\btax\b|(only|just)\b[^\n.]{0,15}\btax\b|(drops?|los(es?|t)|omits?|remov(es?|ed)|missing|without|no longer (adds?|includes?)|forgets?)\b[^\n.]{0,40}\b(price|amount|base|subtotal)\b|1 \+ rate|(do not|don.t|should ?n.t|not) (be )?merge'
flags: i
target: last_message
---
