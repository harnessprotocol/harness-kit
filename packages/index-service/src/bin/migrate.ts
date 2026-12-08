// Process entry point; a separate file so importing the library never runs it.
import { migrate } from "../migrate.js";

migrate()
  .then((applied) => console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Index schema is up to date."))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
