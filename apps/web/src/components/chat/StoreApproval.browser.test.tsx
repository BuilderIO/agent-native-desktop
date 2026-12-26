import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { RegistryContext } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ContextType } from "react";
import { expect, it, vi } from "vite-plus/test";
import { environmentThreadDetails } from "~/state/threads";
import { render } from "../../../test/render";
import { SidebarNeedsYou } from "../sidebar/SidebarNeedsYou";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { TimelineRowCtx } from "./timelineRowContext";

vi.mock("~/state/threads", async (original) => {
  const threads = await original<typeof import("~/state/threads")>();
  return {
    ...threads,
    environmentThreadShells: {
      ...threads.environmentThreadShells,
      quietThreadShellsAtom: Atom.make([
        {
          environmentId: "local",
          id: "install",
          projectId: "store",
          title: "Install Plannotator",
          archivedAt: null,
          deletedAt: null,
          hasPendingApprovals: true,
        },
      ]),
    },
  };
});

it.each(["anchors", "overlaps"])(
  "shows the same scoped mod in Needs you and its approval (%s)",
  async (target) => {
    const summary = "Install Check " + target + " in Plannotator.";
    const args = JSON.stringify({ mods: ["check-" + target], app: "plannotator" }, null, 2);
    const approval = {
      requestId: RuntimeRequestId.make("req-" + target),
      requestKind: "permission" as const,
      createdAt: "2026-12-18T09:15:00.000Z",
      responseCapability: "live" as const,
      detail: summary + "\n\n" + args,
    };
    const pending = Atom.make({ approvals: [approval], userInputs: [] });
    using _requests = vi
      .spyOn(environmentThreadDetails, "pendingRequestsAtom")
      .mockReturnValue(pending as never);
    const respond = vi.fn(async () => {});
    const ctx = {
      respondingRequestIds: [],
      canOperateThread: true,
      onRespondToApproval: respond,
    } as unknown as ContextType<typeof TimelineRowCtx>;
    const registry = AtomRegistry.make();
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <ul>
            <SidebarNeedsYou
              projectByKey={new Map()}
              projectDisplayNameByKey={new Map([["local:store", "No project"]])}
              onOpenThread={vi.fn()}
            />
          </ul>
          <TimelineRowCtx value={ctx}>
            <TimelinePendingApprovalRow approval={approval} />
          </TimelineRowCtx>
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );
    const sidebar = screen.getByTestId("sidebar-needs-you-row");
    await expect.element(sidebar.getByText(summary)).toBeVisible();
    await expect
      .element(screen.getByRole("group", { name: "App permission approval" }).getByText(summary))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain('"mods"');
    await screen.getByRole("button", { name: "Show details" }).click();
    expect(screen.container.textContent).toContain(args);
    await screen.getByRole("button", { name: "Hide details" }).click();
    expect(respond).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Decline" }).click();
    expect(respond).toHaveBeenCalledOnce();
  },
);
