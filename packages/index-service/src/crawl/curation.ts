import { HIDDEN_REPOS, OFFICIAL_REPOS } from "./curation-lists.js";

// Listing rules a person chose, applied with the bar (decided 2026-12-15, specs/index-quality):
// repos listed or hidden by name, and rules for MCP Registry entries by publisher and content.

/** A repo hidden by a person's decision. Revives like the bar's reasons when the decision is withdrawn. */
export const CURATED = "curated";
/** An MCP entry whose registry record lists no remote and no package of any kind. */
export const NO_INSTALL = "no-install";
/** An MCP entry published under a free hosting or aggregator domain, with no repo. */
export const FREE_HOST = "free-host";
/** An MCP entry whose name says it is a test, demo, example or template. */
export const TEST_NAME = "test-name";
export const MCP_REASONS: readonly string[] = [NO_INSTALL, FREE_HOST, TEST_NAME];

const official = new Set(OFFICIAL_REPOS.map((r) => r.toLowerCase()));
const hidden = new Set(Object.keys(HIDDEN_REPOS).map((r) => r.toLowerCase()));

/** "show" for an official repo, "hide" for a hidden one, undefined for the bar to decide. */
export function curatedRepo(name: string): "show" | "hide" | undefined {
  const key = name.toLowerCase();
  if (hidden.has(key)) return "hide";
  if (official.has(key)) return "show";
  return undefined;
}

/** Lowercased names, for the Postgres judge. */
export const OFFICIAL_KEYS: readonly string[] = [...official];
export const HIDDEN_KEYS: readonly string[] = [...hidden];

/**
 * Vendors whose own MCP servers are listed whatever the other rules say, as domains. A registry
 * namespace is the reversed domain: com.stripe and com.stripe.mcp belong to stripe.com.
 */
const VENDOR_DOMAINS = (
  "stripe.com notion.com linear.app atlassian.com cloudflare.com supabase.com vercel.com figma.com paypal.com github.com " +
  "sentry.io shopify.com hubspot.com slack.com microsoft.com google.com googleapis.com amazon.com mongodb.com zapier.com " +
  "asana.com intercom.com squareup.com twilio.com datadoghq.com posthog.com neon.tech planetscale.com huggingface.co canva.com " +
  "wix.com webflow.com monday.com clickup.com airtable.com box.com dropbox.com salesforce.com snowflake.com databricks.com " +
  "elastic.co grafana.com gitlab.com postman.com prisma.io heroku.com netlify.com render.com railway.com plaid.com paddle.com " +
  "calendly.com zoom.us miro.com apify.com exa.ai firecrawl.dev tavily.com context7.com upstash.com sanity.io contentful.com " +
  "mintlify.com buildkite.com circleci.com semgrep.ai snyk.io pagerduty.com newrelic.com honeycomb.io amplitude.com mixpanel.com " +
  "close.com attio.com brex.com ramp.com intuit.com xero.com spotify.com openai.com anthropic.com replicate.com pinecone.io " +
  "qdrant.tech redis.io clickhouse.com temporal.io ngrok.com docusign.com resend.com klaviyo.com ahrefs.com semrush.com"
).split(" ");

/** Free hosting and MCP aggregator domains: anyone can publish under them, so the name proves nothing. */
const FREE_HOST_DOMAINS = (
  "workers.dev vercel.app pages.dev railway.app netlify.app fly.dev pythonanywhere.com lovable.app web.app run.app " +
  "replit.app replit.dev herokuapp.com onrender.com glitch.me deno.dev pulsemcp.com smithery.ai waystation.ai " +
  "universalmcp.app mcparmory.com agentapigate.ai agentapihub.ai"
).split(" ");

const reversed = (domain: string) => domain.split(".").reverse().join(".");
const VENDOR_NS = VENDOR_DOMAINS.map(reversed);
const FREE_HOST_NS = FREE_HOST_DOMAINS.map(reversed);
const under = (ns: string, bases: readonly string[]) => bases.some((b) => ns === b || ns.startsWith(`${b}.`));

/** Words in the part of a name after the slash that mark a test or demo server. */
const TEST_NAME_RE = /(^|[-_./])(test|demo|example|sample|template|hello-?world|my-?server|starter|boilerplate)([-_./]|$)/i;

/**
 * The person-chosen rule for an MCP Registry entry: "show" lists it whatever the bar says, a
 * reason unlists it, undefined leaves it to the bar (listed with no repo, judged by its repo).
 */
export function mcpRule(entry: { name: string; repo?: string; installable: boolean }): "show" | string | undefined {
  const [ns = "", rest = ""] = entry.name.toLowerCase().split("/", 2);
  if (!entry.installable) return NO_INSTALL;
  if (under(ns, VENDOR_NS)) return "show";
  if (TEST_NAME_RE.test(rest)) return TEST_NAME;
  if (entry.repo === undefined && under(ns, FREE_HOST_NS)) return FREE_HOST;
  return undefined;
}
