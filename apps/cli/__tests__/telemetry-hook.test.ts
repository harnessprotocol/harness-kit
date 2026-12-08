import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";
import { attachTelemetryHook, isReleaseBuild } from "../src/commands/telemetry.js";

function makeProgram(send: () => void) {
  const program = new Command();
  program.name("hk").exitOverride().configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program.version("1.0.0");
  program.option("--no-color");
  attachTelemetryHook(program, send);
  program.command("validate").option("--json").action(() => {});
  const t = program.command("telemetry");
  t.command("status").action(() => {});
  t.command("off").action(() => {});
  return program;
}

async function run(args: string[], send: () => void) {
  try {
    await makeProgram(send).parseAsync(args, { from: "user" });
  } catch {
    // commander exits via exitOverride for --help, --version and usage errors
  }
}

describe("telemetry preAction hook (the real CLI uses attachTelemetryHook)", () => {
  it("calls the sender for an ordinary command", async () => {
    const send = vi.fn();
    await run(["validate"], send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("skips telemetry and its subcommands", async () => {
    const send = vi.fn();
    await run(["telemetry", "status"], send);
    await run(["telemetry", "off"], send);
    expect(send).not.toHaveBeenCalled();
  });

  it("skips --help, --version and a usage error", async () => {
    const send = vi.fn();
    await run(["--help"], send);
    await run(["--version"], send);
    await run(["validate", "--no-such-flag"], send);
    await run(["no-such-command"], send);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("isReleaseBuild", () => {
  it("is true only for the boolean true that a HARNESS_RELEASE=1 build defines", () => {
    expect(isReleaseBuild(true)).toBe(true);
    for (const v of [false, undefined, null, "1", "true", 1]) expect(isReleaseBuild(v)).toBe(false);
  });
});
