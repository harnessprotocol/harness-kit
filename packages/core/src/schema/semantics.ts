import type { HarnessConfig, ValidationError } from "../types.js";

// Only the fields that can carry MCP references. Editor variables such as
// ${workspaceFolder} and native dialects such as ${env:NAME} are not declarations.
function references(config: HarnessConfig) {
  const refs = new Map<string, string>();
  for (const [id, server] of Object.entries(config["mcp-servers"] ?? {})) {
    if (!server) continue;
    const fields: [string, string][] = server.transport === "stdio"
      ? [["command", server.command], ...(server.args ?? []).map((arg, i): [string, string] => [`args[${i}]`, arg]),
        ...Object.entries(server.env ?? {}).map(([key, value]): [string, string] => [`env.${key}`, value])]
      : [["url", server.url], ...Object.entries(server.headers ?? {}).map(([key, value]): [string, string] => [`headers.${key}`, value])];
    for (const [field, value] of fields) {
      if (typeof value !== "string") continue;
      for (const match of value.matchAll(/\$\{([A-Z_][A-Z0-9_]*)\}/g)) {
        refs.set(match[1]!, `mcp-servers.${id}.${field}`);
      }
    }
  }
  return refs;
}

/** Native files have no declaration section. Keep names only and never infer values. */
export function declareImportedVariables(config: HarnessConfig): void {
  const declared = new Set(config.env?.map(entry => entry.name));
  for (const [name, path] of references(config)) {
    if (!declared.has(name)) {
      (config.env ??= []).push({ name, description: `Referenced by ${path}.`, sensitive: true });
    }
  }
}

/** Run only after structural validation so malformed input produces schema errors. */
export function semanticErrors(config: HarnessConfig): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const key of ["plugins", "skills", "env"] as const) {
    const seen = new Set<string>();
    for (const [index, entry] of (config[key] ?? []).entries()) {
      if (seen.has(entry.name)) {
        errors.push({ path: `${key}[${index}].name`, message: `duplicate name '${entry.name}' in ${key}` });
      }
      seen.add(entry.name);
    }
  }
  const declared = new Set(config.env?.map(entry => entry.name));
  for (const [name, path] of references(config)) {
    if (!declared.has(name)) errors.push({ path, message: `undeclared variable ${name}. Declare it in env[].` });
  }
  return errors;
}
