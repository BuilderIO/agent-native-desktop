import type {
  BrowserApprovalDecision,
  BrowserPendingApproval,
} from "@t3tools/contracts/browserApproval";
import { BrowserApprovalId } from "@t3tools/contracts/browserApproval";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { BrowserApprovalPrompt } from "./BrowserApprovalCard";

const approval = (
  overrides: Partial<BrowserPendingApproval> & Pick<BrowserPendingApproval, "kind">,
): BrowserPendingApproval => ({
  approvalId: BrowserApprovalId.make("approval-1"),
  threadId: ThreadId.make("thread-1"),
  site: "shop.example.com",
  summary: 'Click "Place order"',
  requestedAt: "2026-11-29T12:00:00.000Z",
  ...overrides,
});

const NO_ROUTER = { router: false /* the prompt does not navigate */ } as const;

describe("BrowserApprovalPrompt", () => {
  it("asks about a step with the site and what it does, and offers approve or deny", async () => {
    await using screen = await render(
      <BrowserApprovalPrompt
        approval={approval({ kind: "action" })}
        icon={null}
        onDecide={vi.fn()}
      />,
      NO_ROUTER,
    );

    await expect.element(screen.getByText("Approve this step?")).toBeVisible();
    await expect.element(screen.getByText("shop.example.com")).toBeVisible();
    await expect.element(screen.getByText('Click "Place order"')).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Deny" })).toBeVisible();
    expect(screen.getByRole("button").elements()).toHaveLength(2);
  });

  it("shows page text as text, never as markup", async () => {
    await using screen = await render(
      <BrowserApprovalPrompt
        approval={approval({ kind: "action", summary: '<img src=x onerror="alert(1)"> **Pay**' })}
        icon={null}
        onDecide={vi.fn()}
      />,
      NO_ROUTER,
    );

    await expect.element(screen.getByText('<img src=x onerror="alert(1)"> **Pay**')).toBeVisible();
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("asks about a site and offers this chat, always, deny and block", async () => {
    await using screen = await render(
      <BrowserApprovalPrompt
        approval={approval({ kind: "site" })}
        icon={null}
        onDecide={vi.fn()}
      />,
      NO_ROUTER,
    );

    await expect.element(screen.getByText("Let the agent use shop.example.com?")).toBeVisible();
    for (const name of ["Allow for this chat", "Always allow", "Deny", "Block site"]) {
      await expect.element(screen.getByRole("button", { name })).toBeVisible();
    }
    expect(screen.getByRole("button").elements()).toHaveLength(4);
  });

  it("asks about a saved login with its label and that the password stays hidden", async () => {
    await using screen = await render(
      <BrowserApprovalPrompt
        approval={approval({ kind: "credential", detail: "work@example.com" })}
        icon={null}
        onDecide={vi.fn()}
      />,
      NO_ROUTER,
    );

    await expect
      .element(screen.getByText("Fill your saved login for shop.example.com?"))
      .toBeVisible();
    await expect.element(screen.getByText("work@example.com")).toBeVisible();
    await expect.element(screen.getByText("The agent never sees your password.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Fill in" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Deny" })).toBeVisible();
    expect(screen.getByRole("button").elements()).toHaveLength(2);
  });

  it("leaves out the login label when the saved login has none", async () => {
    await using screen = await render(
      <BrowserApprovalPrompt
        approval={approval({ kind: "credential" })}
        icon={null}
        onDecide={vi.fn()}
      />,
      NO_ROUTER,
    );

    await expect.element(screen.getByText("The agent never sees your password.")).toBeVisible();
    expect(screen.container.querySelectorAll("span.font-medium")).toHaveLength(0);
  });

  it.each([
    ["Approve", "action", "allow"],
    ["Deny", "action", "deny"],
    ["Fill in", "credential", "allow"],
    ["Allow for this chat", "site", "allow"],
    ["Always allow", "site", "allowSite"],
    ["Block site", "site", "blockSite"],
  ] as const)("sends %s on a %s question as %s", async (name, kind, decision) => {
    const onDecide = vi.fn<(decision: BrowserApprovalDecision) => void>();
    await using screen = await render(
      <BrowserApprovalPrompt approval={approval({ kind })} icon={null} onDecide={onDecide} />,
      NO_ROUTER,
    );

    await userEvent.click(screen.getByRole("button", { name }));

    expect(onDecide).toHaveBeenCalledExactlyOnceWith(decision);
  });

  describe("keyboard", () => {
    it("takes focus onto the card itself, not onto a button", async () => {
      await using screen = await render(
        <BrowserApprovalPrompt
          approval={approval({ kind: "action" })}
          icon={null}
          onDecide={vi.fn()}
        />,
        NO_ROUTER,
      );

      const card = screen.container.querySelector<HTMLElement>("[data-browser-approval]");
      expect(card).not.toBeNull();
      expect(document.activeElement).toBe(card);
    });

    it("denies on Escape", async () => {
      const onDecide = vi.fn<(decision: BrowserApprovalDecision) => void>();
      await using _screen = await render(
        <BrowserApprovalPrompt
          approval={approval({ kind: "site" })}
          icon={null}
          onDecide={onDecide}
        />,
        NO_ROUTER,
      );

      await userEvent.keyboard("{Escape}");

      expect(onDecide).toHaveBeenCalledExactlyOnceWith("deny");
    });

    it("does not approve on Enter while the card, not a button, has focus", async () => {
      const onDecide = vi.fn<(decision: BrowserApprovalDecision) => void>();
      await using _screen = await render(
        <BrowserApprovalPrompt
          approval={approval({ kind: "action" })}
          icon={null}
          onDecide={onDecide}
        />,
        NO_ROUTER,
      );

      await userEvent.keyboard("{Enter}");

      expect(onDecide).not.toHaveBeenCalled();
    });

    it("approves on Enter once the user tabs to the primary button", async () => {
      const onDecide = vi.fn<(decision: BrowserApprovalDecision) => void>();
      await using screen = await render(
        <BrowserApprovalPrompt
          approval={approval({ kind: "action" })}
          icon={null}
          onDecide={onDecide}
        />,
        NO_ROUTER,
      );

      await userEvent.tab();
      await userEvent.tab();
      await expect.element(screen.getByRole("button", { name: "Approve" })).toHaveFocus();
      await userEvent.keyboard("{Enter}");

      expect(onDecide).toHaveBeenCalledExactlyOnceWith("allow");
    });

    it("denies on Escape from a focused button too", async () => {
      const onDecide = vi.fn<(decision: BrowserApprovalDecision) => void>();
      await using screen = await render(
        <BrowserApprovalPrompt
          approval={approval({ kind: "action" })}
          icon={null}
          onDecide={onDecide}
        />,
        NO_ROUTER,
      );

      await act(() => screen.getByRole("button", { name: "Approve" }).element().focus());
      await userEvent.keyboard("{Escape}");

      expect(onDecide).toHaveBeenCalledExactlyOnceWith("deny");
    });

    it("leaves the field the user is typing in alone", async () => {
      const container = document.createElement("div");
      const composer = document.createElement("textarea");
      document.body.append(composer);
      try {
        composer.focus();
        await using _screen = await render(
          <BrowserApprovalPrompt
            approval={approval({ kind: "action" })}
            icon={null}
            onDecide={vi.fn()}
          />,
          { ...NO_ROUTER, container },
        );

        expect(document.activeElement).toBe(composer);
      } finally {
        composer.remove();
      }
    });
  });
});
