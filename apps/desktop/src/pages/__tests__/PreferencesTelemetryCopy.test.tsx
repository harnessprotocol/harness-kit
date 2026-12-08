import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { TELEMETRY_FIELDS } from "@harness-kit/core";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(() => Promise.resolve("1.2.3")) }));
vi.mock("../../lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/telemetry")>();
  return { ...actual, getTelemetryState: () => ({ enabled: true, reason: "default-on", locked: false }) };
});

import PreferencesPage from "../PreferencesPage";

describe("Settings telemetry copy", () => {
  it("lists every published field, built from TELEMETRY_FIELDS", () => {
    render(
      <MemoryRouter>
        <PreferencesPage />
      </MemoryRouter>,
    );
    const copy = screen.getByText(/One anonymous event per day/);
    expect(copy.textContent).toContain(TELEMETRY_FIELDS.join(", "));
  });
});
