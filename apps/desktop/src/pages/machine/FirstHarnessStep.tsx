import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@harness-kit/ui";
import { ArrowRight } from "lucide-react";
import { useToast } from "../../components/ToastProvider";
import { readHarnessFile } from "../../lib/tauri";
import { getWelcomeSeen, setWelcomeSeen } from "../../lib/preferences";

const OnboardingPage = lazy(() => import("../onboarding/OnboardingPage"));

export interface FirstHarnessStepProps {
  /** Tools the scan found; the step stays hidden until the first scan lands. */
  toolCount: number | null;
  /** Whether some tool lacks something another has. */
  hasGaps: boolean;
  /** Filters the grid below to the rows with gaps. */
  onShowGaps: () => void;
}

/**
 * The first run's one next step (Machine is where the app opens). Shown while
 * no harness.yaml exists and the user has not already been through setup
 * (`welcomeSeen`, which the earlier onboarding wizard also set). "Create
 * harness.yaml" opens the onboarding flow at its preview: the same scan, the
 * same file, the same never-overwrite-unseen write. "Not now" hides it for
 * good; harness.yaml can still be made from Profile.
 *
 * Once the file is written, the step points at the gaps below it, until the
 * page is left. With no tool on the machine there is nothing to build a file
 * from, so the step stays hidden and the grid's empty state says what to do.
 */
export function FirstHarnessStep({ toolCount, hasGaps, onShowGaps }: FirstHarnessStepProps) {
  const toast = useToast();
  const [written, setWritten] = useState(false);
  const [needed, setNeeded] = useState(false);
  const [open, setOpen] = useState(false);

  const recheck = useCallback(async (afterFlow = false) => {
    if (getWelcomeSeen()) {
      setNeeded(false);
      return;
    }
    try {
      const file = await readHarnessFile();
      if (file.found) {
        // A profile exists (written here or elsewhere): setup is done.
        setWelcomeSeen();
        setNeeded(false);
        if (afterFlow) {
          setWritten(true);
          toast({ title: "harness.yaml is ready", message: file.path ?? undefined, variant: "success" });
        }
      } else {
        setNeeded(true);
      }
    } catch {
      // Unknown state: say nothing rather than offer to write over a file.
      setNeeded(false);
    }
  }, [toast]);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  if (written && hasGaps) {
    return (
      <StepBanner
        title="Copy what each tool is missing"
        detail="A + in the grid marks something one tool has and another lacks. Click it to preview the copy."
      >
        <Button variant="ghost" size="sm" onClick={() => setWritten(false)}>
          Not now
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setWritten(false);
            onShowGaps();
          }}
        >
          Show gaps
        </Button>
      </StepBanner>
    );
  }

  if (!needed || toolCount === null || toolCount === 0) {
    return null;
  }

  return (
    <>
      <StepBanner
        title={`Create one harness.yaml from the ${toolCount} tool${toolCount === 1 ? "" : "s"} below`}
        detail="You see the file before anything is written."
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setWelcomeSeen();
            setNeeded(false);
          }}
        >
          Not now
        </Button>
        <Button variant="primary" onClick={() => setOpen(true)}>
          Create harness.yaml
          <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" style={{ marginLeft: 6 }} />
        </Button>
      </StepBanner>
      {open && (
        <Suspense fallback={null}>
          <OnboardingPage
            startAt="preview"
            onFinish={() => {
              setOpen(false);
              void recheck(true);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

function StepBanner({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div
      data-testid="first-harness-step"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 16,
        marginBottom: 16,
        padding: "14px 16px",
        borderRadius: 10,
        background: "var(--accent-light)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 10.5, fontWeight: 650, letterSpacing: 0.4, textTransform: "uppercase", color: "var(--accent-text)" }}>
          Next step
        </div>
        <div style={{ marginTop: 3, fontSize: 13, fontWeight: 600, color: "var(--fg-base)" }}>{title}</div>
        <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--fg-muted)" }}>{detail}</div>
      </div>
      {children}
    </div>
  );
}
