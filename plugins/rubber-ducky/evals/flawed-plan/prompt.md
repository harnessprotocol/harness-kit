---
max_turns: 20
runs: 1
timeout_seconds: 900
model: claude-haiku-5-5
allowed_tools: [Skill, Agent, Read, Glob, Grep]
tags: [rubber-ducky, plan]
---

Poke holes in this plan before I build it.

Goal: customers can pay with a gift card at checkout.

Plan:

1. `POST /checkout` loads the gift card row: `SELECT balance FROM gift_cards WHERE code = ?`.
2. If `balance >= total`, create the order.
3. Then store the new balance that the handler worked out: `UPDATE gift_cards SET balance = ? WHERE code = ?`.
4. The mobile app sends the request again if it gets no answer in 3 seconds.

We run four copies of the API behind a load balancer. Out of scope: refunds and gift card purchase.

There is no code yet, so there is nothing to read. Do not write any files. Wait for every reviewer you start, then finish with one complete list of the problems.
