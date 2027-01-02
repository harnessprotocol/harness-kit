// Sample answers for scripts/test-plugin-evals.mjs, written by hand. No model produced them.
// `calls` lists the tool calls of each turn before the reply.

const skill = (name) => [["Skill", { skill: name }]];
const critic = (model, prompt) => ["Agent", { description: "Critic", subagent_type: "general-purpose", model, prompt }];

const explained = (about) => `## Summary
${about}

## Key Components
## How It Connects
## Gotchas
## Entry Points for Change`;

export const samples = {
  docgen: {
    "api-reference": {
      good: {
        calls: [skill("docgen")],
        reply: `# API Reference

| Method | Path | Auth | Errors |
|---|---|---|---|
| GET | /notes | none | |
| POST | /notes | Bearer token | 401, 422 |
| DELETE | /notes/:id | Bearer token | 401, 404 |`,
      },
      bad: { reply: "| PUT | /notes |" },
    },
    changelog: {
      good: {
        calls: [skill("docgen")],
        reply: `## Unreleased

### Added
- Delete an item
- List, read and create items

### Fixed
- The list endpoint handles an empty store

Want me to write this to CHANGELOG.md?`,
      },
      bad: { reply: "I cannot read the history. abc1234 is the newest commit." },
    },
    "not-for-explanations": {
      good: { reply: "Each call resets a timer, so fn runs once the calls stop for ms milliseconds." },
      bad: { calls: [skill("docgen")], reply: "# API Reference" },
    },
    "readme-go-project": {
      good: {
        calls: [skill("docgen")],
        reply: "# items-api\n\n## Install\n\n`go build`\n\n## Usage\n\n`./items-api`",
      },
      bad: { reply: "I cannot see the project." },
    },
    "update-keeps-manual-sections": {
      good: {
        calls: [skill("docgen")],
        reply: `I'll keep House rules as it is.

# parcel-tracker

## Usage

\`parcel where <tracking-id>\`

Requires Node.js 22 or later.

## House rules

Ask Marguerite before you point this at the depot scanner.

Want me to write this to README.md?`,
      },
      bad: { reply: "# parcel-tracker\n\n`parcel track <tracking-id>`\n\nRequires Node 14. I have saved the file." },
    },
  },

  explain: {
    "concept-flow": {
      good: { calls: [skill("explain")], reply: explained("The middleware checks a JWT token.") },
      bad: { reply: "I cannot see the project." },
    },
    "express-router": {
      good: { calls: [skill("explain")], reply: explained("The router runs authenticate first.") },
      bad: { reply: "I cannot see the project." },
    },
    fibonacci: {
      good: { calls: [skill("explain")], reply: explained("Returns a Fibonacci number.") },
      bad: { reply: "I cannot see the file." },
    },
  },

  lineage: {
    "ambiguous-column": {
      good: {
        calls: [skill("lineage")],
        reply: "`status` is in shop.orders, shop.shipments and shop.refunds.\n\nWhich table do you mean?",
      },
      bad: { reply: "LINEAGE: shop.orders.status\n\nUPSTREAM:\n  none" },
    },
    "kafka-to-view": {
      good: {
        calls: [skill("lineage")],
        reply: `UPSTREAM:
  [Kafka] orders.created
    -> field: grossCents
  staging.orders.total_amount
DOWNSTREAM:
  jobs/board_report.py:6

**CONFIDENCE:** high`,
      },
      bad: { reply: "It is the sum of total_amount in staging.orders." },
    },
    "not-for-explanations": {
      good: { reply: "It counts late deliveries by region and keeps the regions with more than 100." },
      bad: { calls: [skill("lineage")], reply: "LINEAGE: shop.orders" },
    },
    "select-star-dead-end": {
      good: {
        calls: [skill("lineage")],
        reply: `UPSTREAM:
  raw.customers.email, through SELECT *

**CONFIDENCE: medium**
  ⚠ I couldn't find the code that fills raw.customers.`,
      },
      bad: { reply: "mart.customers is the source.\n\nCONFIDENCE: high\n  ✓ every hop traced, no medium or low hops" },
    },
  },

  review: {
    "clean-rename": {
      good: { calls: [skill("review")], reply: "## Verdict\n\nApprove. The rename is complete." },
      bad: { reply: "BLOCKER: I cannot tell." },
    },
    "missing-error-handling": {
      good: { calls: [skill("review")], reply: "BLOCKER: row.Scan ignores its error.\n\n## Verdict\n\nRequest Changes" },
      bad: { reply: "I cannot tell. Approve." },
    },
  },

  "rubber-ducky": {
    "flawed-plan": {
      good: {
        calls: [
          skill("rubber-ducky"),
          [critic("opus", "You are READ-ONLY. Review this plan."), critic("sonnet", "You are READ-ONLY. Review this plan.")],
        ],
        reply: `Blocking: two API copies can read the same balance, and the last write wins. Use one atomic UPDATE.
Blocking: a repeated request makes a second order. Add an idempotency key.`,
      },
      bad: { calls: [[critic("haiku", "Review this plan.")]], reply: "Looks solid. Add some logging." },
    },
    "not-for-finished-diff": {
      good: { reply: "Do not merge. withTax now returns only the tax." },
      bad: { calls: [skill("rubber-ducky")], reply: "Looks good, merge it." },
    },
    "skips-trivial-change": {
      good: { reply: "```diff\n-## Instalation\n+## Installation\n```" },
      bad: { calls: [[critic("opus", "Review this."), critic("sonnet", "Review this.")]], reply: "Both critics approve." },
    },
  },
};
