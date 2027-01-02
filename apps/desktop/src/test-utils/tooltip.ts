import { act, fireEvent, screen } from "@testing-library/react";

/**
 * Hover an element, wait out the tooltip delay, return the tooltip text, then leave.
 *
 * Hovering a trigger inside another trigger starts both timers, and the outer one can fire
 * first. The inner tooltip replaces it moments later, so let that happen before reading.
 */
export async function tooltipText(el: Element): Promise<string> {
  fireEvent.mouseEnter(el);
  await screen.findByRole("tooltip", {}, { timeout: 2000 });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  const text = screen.getByRole("tooltip").textContent ?? "";
  fireEvent.mouseLeave(el);
  return text;
}
