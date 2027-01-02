import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FirstHarnessStep } from "../FirstHarnessStep";
import { getWelcomeSeen, setWelcomeSeen } from "../../../lib/preferences";

const mockReadHarnessFile = vi.fn();
vi.mock("../../../lib/tauri", () => ({
  readHarnessFile: (...args: unknown[]) => mockReadHarnessFile(...args),
}));

// The flow it opens has its own tests; here it only has to open at the
// preview and report back.
const onboardingProps = vi.fn();
vi.mock("../../onboarding/OnboardingPage", () => ({
  default: (props: { startAt?: string; onFinish: () => void }) => {
    onboardingProps(props);
    return (
      <button type="button" onClick={props.onFinish}>
        finish flow
      </button>
    );
  },
}));

const onShowGaps = vi.fn();

describe("FirstHarnessStep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockReadHarnessFile.mockResolvedValue({ found: false, content: null, path: null });
  });

  it("offers creating harness.yaml once the scan lands, with the tool count", async () => {
    render(<FirstHarnessStep toolCount={4} hasGaps={false} onShowGaps={onShowGaps} />);
    expect(await screen.findByText(/from the 4 tools below/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create harness\.yaml/i })).toBeInTheDocument();
  });

  it("stays hidden until the first scan lands", async () => {
    render(<FirstHarnessStep toolCount={null} hasGaps={false} onShowGaps={onShowGaps} />);
    await waitFor(() => expect(mockReadHarnessFile).toHaveBeenCalled());
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
  });

  it("stays hidden when a harness.yaml exists, and marks setup done", async () => {
    mockReadHarnessFile.mockResolvedValue({ found: true, content: "x: 1\n", path: "~/.harness/harness.yaml" });
    render(<FirstHarnessStep toolCount={4} hasGaps={false} onShowGaps={onShowGaps} />);
    await waitFor(() => expect(getWelcomeSeen()).toBe(true));
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
  });

  it("stays hidden for someone who already went through setup", async () => {
    setWelcomeSeen();
    render(<FirstHarnessStep toolCount={4} hasGaps={false} onShowGaps={onShowGaps} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
    expect(mockReadHarnessFile).not.toHaveBeenCalled();
  });

  it("stays hidden when the file cannot be read, rather than offer to write over it", async () => {
    mockReadHarnessFile.mockRejectedValue(new Error("denied"));
    render(<FirstHarnessStep toolCount={4} hasGaps={false} onShowGaps={onShowGaps} />);
    await waitFor(() => expect(mockReadHarnessFile).toHaveBeenCalled());
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
  });

  it("Not now hides it for good", async () => {
    const user = userEvent.setup();
    render(<FirstHarnessStep toolCount={2} hasGaps={false} onShowGaps={onShowGaps} />);
    await user.click(await screen.findByRole("button", { name: /not now/i }));
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
    expect(getWelcomeSeen()).toBe(true);
  });

  it("opens the setup flow at its preview, and hides once the file exists", async () => {
    const user = userEvent.setup();
    render(<FirstHarnessStep toolCount={2} hasGaps={false} onShowGaps={onShowGaps} />);
    await user.click(await screen.findByRole("button", { name: /create harness\.yaml/i }));
    expect(await screen.findByRole("button", { name: /finish flow/i })).toBeInTheDocument();
    expect(onboardingProps).toHaveBeenCalledWith(expect.objectContaining({ startAt: "preview" }));

    mockReadHarnessFile.mockResolvedValue({ found: true, content: "x: 1\n", path: "~/.harness/harness.yaml" });
    await user.click(screen.getByRole("button", { name: /finish flow/i }));
    await waitFor(() => expect(screen.queryByTestId("first-harness-step")).toBeNull());
    expect(getWelcomeSeen()).toBe(true);
  });

  it("keeps the step when the flow closes without writing", async () => {
    const user = userEvent.setup();
    render(<FirstHarnessStep toolCount={2} hasGaps={false} onShowGaps={onShowGaps} />);
    await user.click(await screen.findByRole("button", { name: /create harness\.yaml/i }));
    await user.click(await screen.findByRole("button", { name: /finish flow/i }));
    expect(await screen.findByTestId("first-harness-step")).toBeInTheDocument();
    expect(getWelcomeSeen()).toBe(false);
  });

  it("points at the gaps once the file is written, and filters the grid to them", async () => {
    const user = userEvent.setup();
    render(<FirstHarnessStep toolCount={2} hasGaps onShowGaps={onShowGaps} />);
    await user.click(await screen.findByRole("button", { name: /create harness\.yaml/i }));
    mockReadHarnessFile.mockResolvedValue({ found: true, content: "x: 1\n", path: "~/.harness/harness.yaml" });
    await user.click(await screen.findByRole("button", { name: /finish flow/i }));
    await user.click(await screen.findByRole("button", { name: /show gaps/i }));
    expect(onShowGaps).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
  });

  it("does not point at gaps for someone whose harness.yaml already existed", async () => {
    mockReadHarnessFile.mockResolvedValue({ found: true, content: "x: 1\n", path: "~/.harness/harness.yaml" });
    render(<FirstHarnessStep toolCount={2} hasGaps onShowGaps={onShowGaps} />);
    await waitFor(() => expect(getWelcomeSeen()).toBe(true));
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
  });

  it("stays hidden when no tool was found, since there is nothing to build from", async () => {
    render(<FirstHarnessStep toolCount={0} hasGaps={false} onShowGaps={onShowGaps} />);
    await waitFor(() => expect(mockReadHarnessFile).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("first-harness-step")).toBeNull();
  });
});
