import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn(() => Promise.resolve()) }));

const send = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/telemetry")>();
  return { ...actual, maybeSendDesktopTelemetry: send };
});

import { TELEMETRY_KEY } from "../../lib/telemetry";
import { TELEMETRY_SEND_DELAY_MS, TelemetryBanner } from "../TelemetryBanner";

const flush = () => act(async () => { vi.advanceTimersByTime(TELEMETRY_SEND_DELAY_MS); });
const stored = () => JSON.parse(localStorage.getItem(TELEMETRY_KEY) ?? "{}");
const banner = () => screen.queryByRole("region", { name: "Anonymous usage data" });

describe("TelemetryBanner", () => {
  beforeEach(() => {
    localStorage.clear();
    send.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("renders nothing and sends nothing before first paint settles", () => {
    render(<TelemetryBanner />);
    expect(banner()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("shows on first launch, records noticeShownAt, links the docs, then sends", async () => {
    render(<TelemetryBanner />);
    await flush();
    expect(banner()).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Details" })).toHaveAttribute(
      "href", "https://harnesskit.ai/docs/telemetry",
    );
    expect(stored().noticeShownAt).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("first launch: the banner is in the DOM when the sender is invoked", async () => {
    const seen: boolean[] = [];
    send.mockImplementationOnce(() => {
      seen.push(banner() !== null);
      return Promise.resolve();
    });
    render(<TelemetryBanner />);
    await flush();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(seen).toEqual([true]);
  });

  it("returning user (notice already recorded) sends without a banner", async () => {
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify({ noticeShownAt: "2026-12-01T00:00:00.000Z" }));
    render(<TelemetryBanner />);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not show again once the notice was recorded", async () => {
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify({ noticeShownAt: "2026-12-01T00:00:00.000Z" }));
    render(<TelemetryBanner />);
    await flush();
    expect(banner()).toBeNull();
  });

  it("dismiss hides it without turning telemetry off", async () => {
    render(<TelemetryBanner />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(banner()).toBeNull();
    expect(stored().enabled).toBeUndefined();
  });

  it("Turn off sets enabled false, creates no ID and hides the banner", async () => {
    render(<TelemetryBanner />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(stored().enabled).toBe(false);
    expect(stored().id).toBeUndefined();
    expect(banner()).toBeNull();
  });
});
