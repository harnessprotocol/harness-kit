// Generate the compatibility schema served at the URL embedded in Kit 2.x profiles.
// Run from the repository root, redirecting stdout to the Protocol website's
// website/public/schema/v2/harness.schema.json when either source schema changes.
import { readFileSync } from "node:fs";

const read = name => JSON.parse(readFileSync(new URL("../src/schema/" + name, import.meta.url), "utf8"));
const portable = read("harness.schema.json");
const kit = read("harness-v2.schema.json");
const schema = {
  ...portable,
  $id: kit.$id,
  title: "Harness Kit extended project and personal profiles",
  description: "Harness Kit 2 and 2.1 use the portable v1 fields plus scope and vendor blocks. For interoperable documents use Harness Protocol v1.",
  properties: {
    ...portable.properties,
    ...kit.properties,
    $schema: {type: "string", description: "Editor schema for the extended Harness Kit document."},
  },
  allOf: kit.allOf,
};
console.log(JSON.stringify(schema, null, 2));
