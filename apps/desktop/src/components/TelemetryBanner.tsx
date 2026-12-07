import { useEffect, useState } from "react";
import { Info, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-shell";
import { Button } from "@harness-kit/ui";
import { TELEMETRY_FIELDS } from "@harness-kit/core";
import {
  TELEMETRY_DOCS_URL,
  claimTelemetryNotice,
  maybeSendDesktopTelemetry,
  setTelemetryEnabled,
} from "../lib/telemetry";

/** Delay after mount so first paint and page data loading are never held up. */
export const TELEMETRY_SEND_DELAY_MS = 2000;

/**
 * First-launch telemetry notice, mounted once at the app root. After first
 * paint it records that the notice was shown, shows it, then sends the day's
 * event in the background. A send happens only after the notice was shown.
 */
export function TelemetryBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (claimTelemetryNotice()) setVisible(true);
      void maybeSendDesktopTelemetry();
    }, TELEMETRY_SEND_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <div
      className="hk-toast"
      role="region"
      aria-label="Anonymous usage data"
      style={{ position: "fixed", bottom: 16, left: 16, zIndex: 1100, maxWidth: 420 }}
    >
      <span className="hk-toast-icon" aria-hidden="true" style={{ color: "var(--accent)" }}>
        <Info size={16} strokeWidth={1.7} />
      </span>
      <div>
        <div className="hk-toast-title">Anonymous usage data</div>
        <div className="hk-toast-message">
          Harness Kit sends one anonymous event per day: {TELEMETRY_FIELDS.join(", ")}.{" "}
          <a
            href={TELEMETRY_DOCS_URL}
            style={{ color: "var(--accent)" }}
            onClick={(e) => {
              e.preventDefault();
              open(TELEMETRY_DOCS_URL).catch(() => {});
            }}
          >
            Details
          </a>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <Button
            size="sm"
            onClick={() => {
              setTelemetryEnabled(false);
              setVisible(false);
            }}
          >
            Turn off
          </Button>
        </div>
      </div>
      <button
        type="button"
        className="hk-reset-btn"
        style={{ marginLeft: "auto" }}
        onClick={() => setVisible(false)}
        aria-label="Dismiss"
      >
        <X size={14} strokeWidth={1.7} color="var(--fg-subtle)" />
      </button>
    </div>
  );
}
