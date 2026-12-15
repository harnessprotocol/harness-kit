import { expect, it } from "vitest";
import fixtures from "../fixtures/protocol-v1/validation.json" with { type: "json" };
import { validateHarnessYaml } from "../src/schema/validate.js";

it.each(fixtures)("Protocol v1 validation: $id", ({ document, error }) => {
  const result = validateHarnessYaml(JSON.stringify(document));
  expect(result.valid).toBe(error === null);
  if (error === "undeclared-env") expect(result.errors[0]?.message).toContain("undeclared");
  if (error === "duplicate-name") expect(result.errors[0]?.message).toContain("duplicate");
});
