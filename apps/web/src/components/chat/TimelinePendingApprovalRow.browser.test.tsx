import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ContextType } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

import type { PendingApproval } from "../../session-logic";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { TimelineRowCtx } from "./timelineRowContext";

const baseCtx = {
  respondingRequestIds: [],
  canOperateThread: true,
  onRespondToApproval: vi.fn(async () => {}),
  workspaceRoot: undefined,
} as unknown as ContextType<typeof TimelineRowCtx>;

function makeApproval(overrides: Partial<PendingApproval>): PendingApproval {
  return {
    requestId: RuntimeRequestId.make("req-1"),
    requestKind: "permission",
    createdAt: "2026-12-17T09:15:00.000Z",
    responseCapability: "live",
    ...overrides,
  };
}

describe("TimelinePendingApprovalRow", () => {
  it("shows plain-language summary by default and toggles raw JSON details for FigCraft and sibling apps", async () => {
    const rawJson = JSON.stringify(
      {
        target: "97710479-d4a3-4b11-9e01-abc123",
        elements: [{ type: "rectangle", name: "Door Step", x: 140, y: 436, width: 70, height: 8 }],
      },
      null,
      2,
    );
    const approval = makeApproval({
      detail: `Create 1 frame (Winter Cottage) with 12 rectangles, 4 ellipses in the open app.\n\n${rawJson}\n... 8378 more characters not shown (sha256 8ea7dcacf63de273)`,
    });

    await using screen = await render(
      <TimelineRowCtx value={baseCtx}>
        <TimelinePendingApprovalRow approval={approval} />
      </TimelineRowCtx>,
    );

    await expect
      .element(
        screen.getByText(
          "Create 1 frame (Winter Cottage) with 12 rectangles, 4 ellipses in the open app.",
        ),
      )
      .toBeVisible();
    expect(screen.container.textContent).not.toContain('"Door Step"');
    expect(screen.container.textContent).not.toContain("sha256");

    await screen.getByRole("button", { name: "Show details" }).click();
    await expect.element(screen.getByRole("button", { name: "Hide details" })).toBeVisible();
    expect(screen.container.textContent).toContain('"Door Step"');
    expect(screen.container.textContent).toContain("sha256 8ea7dcacf63de273");

    await screen.getByRole("button", { name: "Hide details" }).click();
    await expect.element(screen.getByRole("button", { name: "Show details" })).toBeVisible();
    expect(screen.container.textContent).not.toContain('"Door Step"');
  });

  it("summarizes raw agent_native_app_call JSON while keeping shell commands verbatim", async () => {
    const docsWrite = makeApproval({
      requestId: RuntimeRequestId.make("req-docs"),
      detail: JSON.stringify(
        { app: "content", tool: "update-content-page", arguments: { pageId: "doc-1" } },
        null,
        2,
      ),
    });

    await using screen = await render(
      <TimelineRowCtx value={baseCtx}>
        <TimelinePendingApprovalRow approval={docsWrite} />
      </TimelineRowCtx>,
    );

    await expect.element(screen.getByText("Content · Update content page")).toBeVisible();
    expect(screen.container.textContent).not.toContain('"pageId"');
    await expect.element(screen.getByRole("button", { name: "Show details" })).toBeVisible();

    const shellCommand = makeApproval({
      requestId: RuntimeRequestId.make("req-cmd"),
      requestKind: "command",
      detail: "git status --short",
    });
    await screen.rerender(
      <TimelineRowCtx value={baseCtx}>
        <TimelinePendingApprovalRow approval={shellCommand} />
      </TimelineRowCtx>,
    );
    await expect.element(screen.getByText("git status --short")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Show details" }))
      .not.toBeInTheDocument();
  });
});
