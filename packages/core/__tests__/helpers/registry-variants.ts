import { SURFACES } from "../../src/surfaces/registry.js";
import type { SurfaceDescriptor, SurfaceId } from "../../src/surfaces/types.js";

/**
 * The compiled-in registry with one surface's MCP stores removed. Tests that
 * need "a harness with no MCP concept" (`notApplicable`) or "a concept with no
 * locally managed store" (`unmanaged`) use this, because every shipped surface
 * now has an MCP store (pi gained built-in MCP on 2026-12-07).
 */
export function registryWithoutMcp(
  id: SurfaceId,
  mode: "not-applicable" | "unmanaged",
): readonly SurfaceDescriptor[] {
  return SURFACES.map((surface) =>
    surface.id !== id
      ? surface
      : {
          ...surface,
          stores: surface.stores.filter((store) => store.kind !== "mcp-server"),
          notApplicable:
            mode === "not-applicable" ? [...surface.notApplicable, "mcp-server" as const] : surface.notApplicable,
        },
  );
}
