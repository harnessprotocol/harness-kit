import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn(() => Promise.resolve()) }));

const send = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/telemetry")>();
  return { ...actual, maybeSendDesktopTelemetry: send };
});

import { TELEMETRY_KEY } from "../../lib/telemetry";
import { setWelcomeSeen } from "../../lib/preferences";
import { TELEMETRY_SEND_DELAY_MS, TelemetryBanner } from "../TelemetryBanner";

const flush = () => act(async () => { vi.advanceTimersByTime(TELEMETRY_SEND_DELAY_MS); });
const stored = () => JSON.parse(localStorage.getItem(TELEMETRY_KEY) ?? "{}");
const banner = () => screen.queryByRole("region", { name: "Anonymous usage data" });

describe("TelemetryBanner", () => {
  beforeEach(() => {
    localStorage.clear();
    // First-launch setup is done unless a test says otherwise.
    localStorage.setItem("hk-welcome-seen", "true");
    send.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("waits while first-launch setup is open, then shows once it finishes", async () => {
    localStorage.removeItem("hk-welcome-seen");
    render(<TelemetryBanner />);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(banner()).toBeNull();
    expect(stored().noticeShownAt).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    act(() => setWelcomeSeen());
    await flush();
    expect(banner()).toBeInTheDocument();
  });

  it("renders nothing and sends nothing before first paint settles", () => {
    render(<TelemetryBanner />);
    expect(banner()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("shows on first launch, records noticeShownAt, links the docs, and sends nothing", async () => {
    render(<TelemetryBanner />);
    await flush();
    expect(banner()).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Details" })).toHaveAttribute(
      "href", "https://harnesskit.ai/docs/telemetry",
    );
    expect(stored().noticeShownAt).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(send).not.toHaveBeenCalled();
  });

  it("the next launch (notice recorded) sends, without showing the banner again", async () => {
    const first = render(<TelemetryBanner />);
    await flush();
    expect(send).not.toHaveBeenCalled();
    first.unmount();
    render(<TelemetryBanner />);
    await flush();
    expect(banner()).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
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
