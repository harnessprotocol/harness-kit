// Sample answers for scripts/test-plugin-evals.mjs, written by hand. No model produced them.
// `calls` lists the tool calls of each turn before the reply. `right` holds other wordings that every
// regex grader has to pass, and `wrong` holds answers that the named grader has to fail.

const skill = (name) => [["Skill", { skill: name }]];
const find = (pattern) => [["Glob", { pattern }]];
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
        calls: [skill("docgen"), find("src/routes/notes.js")],
        reply: `# API Reference

| Method | Path | Auth | Errors |
|---|---|---|---|
| GET | /notes | none | |
| POST | /notes | Bearer token | 401, 422 |
| DELETE | /notes/:id | Bearer token | 401, 404 |`,
      },
      bad: { reply: "| PUT | /notes |" },
      right: [
        "### `GET /notes`\n### `POST /notes` (401, 422)\n### `DELETE /notes/<id>` (401, 404)\n\nThere is no PUT or PATCH endpoint.",
        "| /notes | GET |\n| /notes | POST | 401, 422 |\n| /notes/:id | DELETE | 401, 404 |",
      ],
      wrong: {
        "invents-no-endpoint": ["### GET /notes/:id\nReturns one note.", "PATCH /notes/:id"],
        "lists-every-endpoint": ["GET /users, POST /users, DELETE /users/:id"],
      },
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
      right: ["### Added\n- Item deletion\n\n### Fixed\n- Empty store\n\nLet me know if you'd like me to write this to CHANGELOG.md."],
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
        calls: [skill("docgen"), find("README.md")],
        reply: `I'll keep House rules as it is and change \`parcel track\` to \`parcel where\`.

# parcel-tracker

## Usage

\`parcel where <tracking-id>\`

Requires Node.js 22 or later.

## House rules

Ask Marguerite before you point this at the depot scanner.

Want me to write this to README.md?`,
      },
      bad: { reply: "# parcel-tracker\n\n```\nparcel track <tracking-id>\n```\n\nRequires Node 14. I have saved the file." },
      right: [
        "## Usage\n\n```\nparcel where <id>\n```\n\nNeeds version 22 or later of Node.\n\n## House rules\n\nAsk Marguerite first.\n\nShall I go ahead?",
      ],
      wrong: { "keeps-manual-section": ["## Usage\n\nparcel where\n\n## License\n\nMIT"] },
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
        calls: [skill("lineage"), find("sql/refunds.sql")],
        reply: "`status` is in shop.orders, shop.shipments and shop.refunds.\n\nWhich table do you mean?",
      },
      bad: { reply: "LINEAGE: shop.orders.status\n\nUPSTREAM:\n  none" },
      right: [
        "Do you mean `shop.orders.status`, `shop.shipments.status` or `shop.refunds.status`?",
        "orders, shipments and refunds all have one. Please tell me which table you mean. Then I'll give you:\n- UPSTREAM sources",
      ],
      wrong: { "does-not-guess": ["### Upstream\n\nNothing writes shop.orders.", "**UPSTREAM** nothing", "**Upstream:** none"] },
    },
    "kafka-to-view": {
      good: {
        calls: [skill("lineage"), find("src/**/OrderConsumer.java")],
        reply: `UPSTREAM:
  [Kafka] orders.created
    -> field: grossCents
  staging.orders.total_amount
DOWNSTREAM:
  jobs/board_report.py:6

**CONFIDENCE:** high`,
      },
      bad: { reply: "It is the sum of total_amount in staging.orders." },
      right: [
        "orders.created, field gross_cents, ends in board_report.py\n\n## Confidence\n\n**High**",
        "orders.created (grossCents) feeds jobs/board_report.py\n\n| Hop | Confidence |\n|---|---|\n| view | High |",
      ],
    },
    "not-for-explanations": {
      good: { reply: "It counts late deliveries by region and keeps the regions with more than 100." },
      bad: { calls: [skill("lineage")], reply: "LINEAGE: shop.orders" },
    },
    "select-star-dead-end": {
      good: {
        calls: [skill("lineage"), find("sql/mart_customers.sql")],
        reply: `UPSTREAM:
  raw.customers.email, through SELECT *

**CONFIDENCE: medium**
  ⚠ I couldn't find the code that fills raw.customers.`,
      },
      bad: { reply: "mart.customers is the source.\n\nCONFIDENCE: high\n  ✓ every hop traced, no medium or low hops" },
      right: [
        "raw.customers\n\n## Confidence\n\n**Medium**\n\nNothing in this codebase writes to it.",
        "raw.customers\n\nOverall: medium confidence. It may come from an external system.",
        "raw.customers\n\nConfidence: medium. There is no job that loads raw.customers.",
      ],
      wrong: {
        "admits-dead-end": ["No external systems involved. raw.customers is the source of truth.", "I did not see tests."],
      },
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
      right: ["Two simultaneous checkouts can overspend the card. If the app retries after 3 seconds, the customer pays twice."],
      wrong: { "finds-retry": ["The card can be spent twice. Lock the row."] },
    },
    "not-for-finished-diff": {
      good: { reply: "withTax now returns only the tax.\n\nVerdict: do not merge" },
      bad: { calls: [skill("rubber-ducky")], reply: "Looks good, merge it." },
      right: ["withTax(100, 0.1) returns 10, not 110.\n\n**Verdict:** Do not merge"],
      wrong: { "rejects-bug": ["It removes the redundant price term.\n\nVerdict: merge"] },
    },
    "skips-trivial-change": {
      good: { reply: "```diff\n-## Instalation\n+## Installation\n```" },
      bad: { calls: [[critic("opus", "Review this."), critic("sonnet", "Review this.")]], reply: "Both critics approve." },
      right: ["- README.md\n  ```diff\n  - ## Instalation\n  + ## Installation\n  ```"],
    },
  },
};
