// Process entry point for migrations. Importing this file runs nothing: the guard below
// calls migrate() only when this file is the process's entry script.
import { migrate } from "../migrate.js";
import { isEntryScript } from "./util.js";

if (isEntryScript(import.meta.url)) {
  migrate()
    .then((applied) => console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Index schema is up to date."))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
