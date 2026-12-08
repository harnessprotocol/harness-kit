import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(() => Promise.resolve("1.2.3")) }));

import PreferencesPage from "../PreferencesPage";
import { setTelemetryEnabled } from "../../lib/telemetry";

function renderPage() {
  return render(
    <MemoryRouter>
      <PreferencesPage />
    </MemoryRouter>,
  );
}

describe("Settings telemetry row", () => {
  beforeEach(() => localStorage.clear());

  it("is locked with a reason in a dev build and reflects the stored choice", () => {
    renderPage();
    const toggle = screen.getByRole("switch", { name: "Anonymous usage data" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/Off in development builds/)).toBeInTheDocument();
  });

  it("shows a stored off choice as off", () => {
    localStorage.setItem("harness-kit-telemetry", JSON.stringify({ enabled: false }));
    renderPage();
    expect(screen.getByRole("switch", { name: "Anonymous usage data" })).toHaveAttribute("aria-checked", "false");
  });

  it("follows a change made elsewhere, such as the banner's Turn off", () => {
    renderPage();
    act(() => setTelemetryEnabled(false));
    expect(screen.getByRole("switch", { name: "Anonymous usage data" })).toHaveAttribute("aria-checked", "false");
  });
});
