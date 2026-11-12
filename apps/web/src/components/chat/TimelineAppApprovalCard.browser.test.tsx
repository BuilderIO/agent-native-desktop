import type { ReactNode } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { TimelineEntry } from "../../session-logic";
import type { ToolApprovalRequest } from "./toolApprovalRequest";
import { PendingAppApprovals } from "./PendingAppApprovals";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TimelineAppApprovalCard } from "./TimelineAppApprovalCard";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({ shell: { openExternal } }),
}));

const approvalState = vi.hoisted(() => ({ request: null as ToolApprovalRequest | null }));
const decideApproval = vi.hoisted(() =>
  vi.fn<() => Promise<import("@agent-native/shell").WorkspaceAppApprovalOutcome>>(
    async () => "approved",
  ),
);
const serverDecision = vi.hoisted(() => vi.fn());
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    serverEnvironment: { decideAppActionApproval: { permissionAtom: () => allowed } },
  };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => serverDecision }));
vi.mock("@agent-native/shell", () => ({
  decideWorkspaceAppApproval: decideApproval,
  refreshWorkspaceApps: vi.fn(),
}));
vi.mock("./V2ItemInspector", () => ({
  FetchedAppApproval: ({ children }: { children: (request: ToolApprovalRequest) => ReactNode }) =>
    approvalState.request ? children(approvalState.request) : null,
}));

const entries = [
  {
    id: "held-call",
    kind: "work",
    createdAt: "2026-01-01T00:00:00Z",
    entry: {
      id: "held-call",
      createdAt: "2026-01-01T00:00:00Z",
      label: "App call",
      tone: "tool",
      projectedItem: {
        sourceItemId: "held-call",
        item: {
          type: "dynamic_tool",
          status: "completed",
          toolName: "mcp__t3-code__agent_native_app_call",
        },
      },
    },
  },
] as unknown as ReadonlyArray<TimelineEntry>;

function setup() {
  openExternal.mockClear();
  decideApproval.mockReset().mockResolvedValue("approved");
  serverDecision.mockReset();
  approvalState.request = null;
}

const request = {
  url: "https://labs.agent-native.com/mail-2/approve?code=qa-code",
  message: "Show the user this link and ask them to sign in to Mail and approve access.",
  appName: "Mail",
  actionName: null,
  preCleared: false,
};

describe("TimelineAppApprovalCard", () => {
  it("names the app, says it needs approval (not a transient failure) and opens the link", async () => {
    setup();
    await using _screen = await render(<TimelineAppApprovalCard request={request} />);
    await expect.element(page.getByText("Sign in to Mail to let the agent use it")).toBeVisible();
    // The point of the card: it must not read as a transient failure.
    await expect
      .element(page.getByText(/Approval needed - this is not a temporary error/))
      .toBeVisible();
    await expect.element(page.getByText(request.url)).toBeVisible();
    const button = page.getByRole("button", { name: "Open the Mail approval link" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(request.url));
  });

  it("falls back to a neutral name when the tool result names no app", async () => {
    setup();
    await using _screen = await render(
      <TimelineAppApprovalCard request={{ ...request, appName: null }} />,
    );
    await expect
      .element(page.getByText("Sign in to the app to let the agent use it"))
      .toBeVisible();
  });
});

describe("PendingAppApprovals expiry", () => {
  const pending = () => (
    <PendingAppApprovals
      entries={entries}
      environmentId={EnvironmentId.make("expiry-test")}
      onSendAppMessage={async () => {}}
    />
  );

  it.each([false, true])(
    "ignores an already expired request (preCleared: %s)",
    async (preCleared) => {
      setup();
      using _now = vi.spyOn(Date, "now").mockReturnValue(2000);
      approvalState.request = {
        ...request,
        actionName: "manage-thread",
        preCleared,
        expiresAt: 1000,
      };
      await using _screen = await render(pending());
      await expect
        .element(page.getByRole("group", { name: "Approval needed for Mail" }))
        .not.toBeInTheDocument();
      expect(decideApproval).not.toHaveBeenCalled();
    },
  );

  it("removes the card at expiry and cancels the timer on unmount", async () => {
    setup();
    using _now = vi.spyOn(Date, "now").mockReturnValue(1000);
    approvalState.request = { ...request, actionName: "manage-thread", expiresAt: 2234 };
    const timers = new Map<number, () => void>();
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    using _timer = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((callback, delay, ...args) => {
        if (delay !== 1234) return realSetTimeout(callback, delay, ...args);
        timers.set(-1, callback as () => void);
        return -1 as unknown as ReturnType<typeof setTimeout>;
      });
    using _clear = vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
      if (Number(id) === -1) timers.delete(-1);
      else realClearTimeout(id);
    });
    {
      await using _screen = await render(pending());
      await expect
        .element(page.getByRole("button", { name: "Approve manage-thread in Mail" }))
        .toBeVisible();
      expect(timers.size).toBe(1);
      timers.get(-1)?.();
      await expect
        .element(page.getByRole("group", { name: "Approval needed for Mail" }))
        .not.toBeInTheDocument();
      expect(decideApproval).not.toHaveBeenCalled();
    }
    expect(timers.size).toBe(0);
  });
});

describe("app decision continuations", () => {
  const original = {
    environmentId: EnvironmentId.make("original-environment"),
    threadId: ThreadId.make("original-thread"),
  };
  const other = {
    environmentId: EnvironmentId.make("other-environment"),
    threadId: ThreadId.make("other-thread"),
  };
  const held = { ...request, actionName: "invite-event-participants" };
  it.each([false, true])(
    "captures the request destination before awaiting (desktop: %s)",
    async (desktop) => {
      setup();
      const gate = desktop
        ? {
            ...held,
            desktopAction: {
              id: "gate",
              app: "calendar",
              tool: held.actionName,
              arguments: { attendees: "a@example.com" },
            },
          }
        : held;
      let resolveDecision!: () => void;
      if (desktop)
        serverDecision.mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveDecision = () => resolve(AsyncResult.success(undefined));
            }),
        );
      else
        decideApproval.mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveDecision = () => resolve("approved");
            }),
        );
      const send = vi.fn(async (_text: string, _target: typeof original | undefined) => {});
      await using screen = await render(
        <TimelineAppApprovalCard request={gate} threadRef={original} onSendAppMessage={send} />,
      );
      if (desktop) await expect.element(page.getByText(/a@example.com/)).toBeVisible();
      await userEvent.click(
        page.getByRole("button", { name: "Approve invite-event-participants in Mail" }),
      );
      await screen.rerender(
        <TimelineAppApprovalCard request={gate} threadRef={other} onSendAppMessage={send} />,
      );
      resolveDecision();
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining("Run it again"),
          original,
        ),
      );
      if (desktop)
        expect(serverDecision).toHaveBeenCalledWith({
          environmentId: original.environmentId,
          input: {
            threadId: original.threadId,
            id: "gate",
            app: "calendar",
            tool: held.actionName,
            arguments: { attendees: "a@example.com" },
            decision: "approve",
          },
        });
    },
  );

  it.each(["already_decided", "expired"] as const)(
    "never continues a stale %s app request",
    async (outcome) => {
      setup();
      decideApproval.mockResolvedValue(outcome);
      const send = vi.fn(async () => {});
      await using _screen = await render(
        <TimelineAppApprovalCard request={held} threadRef={original} onSendAppMessage={send} />,
      );
      await userEvent.click(
        page.getByRole("button", { name: "Deny invite-event-participants in Mail" }),
      );
      await expect
        .element(
          page.getByText(
            outcome === "expired" ? /This request expired/ : /already decided or used/,
          ),
        )
        .toBeVisible();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("keeps a failed server decision inline without continuing the agent", async () => {
    setup();
    serverDecision.mockResolvedValue(
      AsyncResult.failure(Cause.fail(new Error("This approval expired."))),
    );
    const send = vi.fn(async () => {});
    const gate = {
      ...held,
      desktopAction: {
        id: "gate",
        app: "calendar",
        tool: held.actionName,
        arguments: { attendees: "a@example.com" },
      },
    };
    await using _screen = await render(
      <TimelineAppApprovalCard request={gate} threadRef={original} onSendAppMessage={send} />,
    );
    await userEvent.click(
      page.getByRole("button", { name: "Approve invite-event-participants in Mail" }),
    );
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(send).not.toHaveBeenCalled();
  });
});
