#!/usr/bin/env node
import { lookUp } from "./carriers.js";

const [command, id] = process.argv.slice(2);

if (command !== "where" || !id) {
  console.error("Usage: parcel where <tracking-id>");
  process.exit(1);
}

console.log((await lookUp(id)).location);
