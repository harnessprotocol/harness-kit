import { describe, expect, it } from "vitest";
import {
  REDACTED,
  redactFieldForDisplay,
  redactFileContent,
  redactForDisplay,
  parseErrorMessage,
  redactText,
} from "../src/portability/redact.js";
import { fakeSecret } from "./helpers/fake-secret.js";

const token = fakeSecret("ghp_", "a".repeat(36));
const plain = fakeSecret("plain-", "value-1");

describe("redactForDisplay", () => {
  it("hides every literal in env and header maps, whatever the name", () => {
    const out = redactForDisplay({
      "mcp-servers": {
        a: { command: "npx", env: { DB_PASS: plain, PORT: 5432 } },
        b: { url: "https://example.com/mcp", headers: { "X-Thing": plain } },
        c: { environment: { OTHER: plain }, http_headers: { H: plain } },
      },
    });
    expect(JSON.stringify(out)).not.toContain(plain);
    expect(JSON.stringify(out)).not.toContain("5432");
    expect(out["mcp-servers"].a.command).toBe("npx");
  });

  it("keeps references and hides a literal fallback", () => {
    const refs = {
      A: "${A}",
      B: "${env:B}",
      C: "Bearer ${C}",
      D: "{env:D}",
      E: `\${E:-${plain}}`,
    };
    expect(redactForDisplay({ env: refs })).toEqual({ env: { ...refs, E: REDACTED } });
  });

  it("hides multi-line header and env values, keeping the spacing", () => {
    const out = redactForDisplay({ args: ["-H", `X-Thing:  ${plain}\n${plain}`, "-e", `NAME=a\n${plain}`] });
    expect(out.args).toEqual(["-H", `X-Thing:  ${REDACTED}`, "-e", `NAME=${REDACTED}`]);
  });

  it("hides multi-line values attached to a flag", () => {
    const out = redactForDisplay({ args: [`--header=X-Thing: a\n${plain}`, `-eNAME=a\n${plain}`] });
    expect(out.args).toEqual([`--header=X-Thing: ${REDACTED}`, `-eNAME=${REDACTED}`]);
  });

  it("hides credentials carried in args and URLs", () => {
    const out = redactForDisplay({
      args: ["--token", plain, "--header", `X-Key: ${plain}`, "-e", `NAME=${plain}`, `--api-key=${plain}`, token],
      url: `https://user:${plain}@example.com/mcp?apikey=${plain}`,
    });
    expect(JSON.stringify(out)).not.toContain(plain);
    expect(JSON.stringify(out)).not.toContain(token);
    expect(out.url).toContain("example.com/mcp");
  });

  it("keeps env declaration names and hides sensitive defaults", () => {
    const env = [{ name: "API_TOKEN", description: "The token.", default: plain }];
    expect(redactForDisplay({ env })).toEqual({
      env: [{ name: "API_TOKEN", description: "The token.", default: REDACTED }],
    });
  });

  it("hides a diff delta value by its path", () => {
    expect(redactFieldForDisplay("env.NAME", plain)).toBe(REDACTED);
    expect(redactFieldForDisplay("command", "npx")).toBe("npx");
  });
});

describe("redactText", () => {
  it.each([
    `run with ${token}`,
    `API_KEY=${plain}`,
    `"password": "${plain}"`,
    `Authorization: Bearer ${plain}`,
    `postgres://admin:${plain}@db/app`,
  ])("hides the credential in free text (%#)", (text) => {
    const out = redactText(text);
    expect(out).not.toContain(plain);
    expect(out).not.toContain(token);
  });

  it("leaves ordinary prose and references alone", () => {
    const text = "Keys are rotated monthly. Set API_KEY=${API_KEY}. Token: see the vault.";
    expect(redactText(text)).toBe(text);
  });
});

describe("redactFileContent", () => {
  it("redacts JSONC in place and keeps comments", () => {
    const out = redactFileContent(
      ".vscode/mcp.json",
      `{\n  // old API_KEY=${plain}\n  "servers": { "a": { "env": { "X": "${plain}" } } },\n}\n`,
    );
    expect(out).not.toContain(plain);
    expect(out).toContain("// old");
    expect(out).toContain(`"X": "${REDACTED}"`);
  });

  it("redacts TOML env tables", () => {
    const out = redactFileContent(".codex/config.toml", `[mcp_servers.a.env]\nX = "${plain}"\n`);
    expect(out).not.toContain(plain);
  });

  it("withholds a structured file it cannot parse", () => {
    const out = redactFileContent(".mcp.json", `{"env": {"X": "${plain}"`);
    expect(out).not.toContain(plain);
    expect(out).toContain("content hidden");
  });
});

describe("shapes found in review", () => {
  // No digits and no token prefix: only position can mark it.
  const word = fakeSecret("Hunter", "twoabcdef");

  it.each([
    { args: [`--github-token=${plain}`] },
    { args: ["--pass", plain] },
    { args: [`-eNAME=${plain}`, `--env=NAME=${plain}`] },
    { env: [`NAME=${plain}`] },
    { env: [{ name: "NAME", value: plain }] },
    { shell_environment_policy: { set: { DB: plain } } },
    { extensions: { gh: { envs: { NAME: plain } } } },
    { inputs: [{ id: "a", password: true, default: plain }] },
    { auth: { bearer: plain } },
    { OTEL_EXPORTER_OTLP_HEADERS: `x=${plain}` },
    { url: `https://x.example.com/u/${fakeSecret("a1b2c3d4", "e5f6a7b8")}/mcp?k=${plain}` },
    { command: `curl -u admin:${plain} https://example.com` },
  ])("hides %j", (value) => {
    const out = JSON.stringify(redactForDisplay(value));
    expect(out).toContain(REDACTED);
    expect(out).not.toContain(plain);
    expect(out).not.toContain("e5f6a7b8");
  });

  it.each([
    `Database password: ${word}`,
    `"apiKey" : "${plain}"`,
    `API_KEY = ${plain}`,
    "```json\n{\"env\":{\"A\":\"" + plain + "\"}}\n```",
  ])("hides a labelled value in prose (%#)", (text) => {
    const out = redactText(text);
    expect(out).not.toContain(word);
    expect(out).not.toContain(plain);
  });

  it("hides a lone argument delta but names flags", () => {
    expect(redactFieldForDisplay("args[1]", plain)).toBe(REDACTED);
    expect(redactFieldForDisplay("args[0]", "--local")).toBe("--local");
  });

  it("drops the source text a parser quotes", () => {
    expect(parseErrorMessage(new Error(`bad TOML\n\n3: env = ${plain}`))).toBe("bad TOML");
    expect(parseErrorMessage(new Error(`Unexpected token, "{${plain}" is not valid JSON`))).toBe("Unexpected token");
    expect(parseErrorMessage(new Error(`Unexpected token, "{\n ${plain}\n}" is not valid JSON`))).toBe("Unexpected token");
  });
});
