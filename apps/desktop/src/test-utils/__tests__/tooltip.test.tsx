import { Tooltip } from "@harness-kit/ui";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { tooltipText } from "../tooltip";

it("reads the inner tooltip when the outer trigger's timer fires first", async () => {
  render(
    <Tooltip content="outer" delay={100}>
      <div>
        <Tooltip content="inner" delay={120}>
          <span>badge</span>
        </Tooltip>
      </div>
    </Tooltip>,
  );
  expect(await tooltipText(screen.getByText("badge"))).toBe("inner");
});
