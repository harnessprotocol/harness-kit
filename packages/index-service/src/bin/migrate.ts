// Process entry point for migrations. Importing this file runs nothing: the guard below
// calls migrate() only when this file is the process's entry script.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrate } from "../migrate.js";

function isEntryScript(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryScript()) {
  migrate()
    .then((applied) => console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Index schema is up to date."))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
