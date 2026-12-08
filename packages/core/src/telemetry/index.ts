// Pure surface only. state.ts (node:fs) is exported from ../node.ts.
export type {
  TelemetryApp,
  TelemetryArch,
  TelemetryEvent,
  TelemetryOs,
  TelemetryState,
} from "./event.js";
export { TELEMETRY_FIELDS, buildEvent, utcDay } from "./event.js";
export type { TelemetryReason } from "./resolve.js";
export { resolveTelemetry } from "./resolve.js";
export { validateEvent } from "./validate.js";
