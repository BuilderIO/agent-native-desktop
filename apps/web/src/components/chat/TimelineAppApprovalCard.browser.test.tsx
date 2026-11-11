import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TimelineAppApprovalCard } from "./TimelineAppApprovalCard";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({ shell: { openExternal } }),
}));

const request = {
  url: "https://labs.agent-native.com/mail-2/approve?code=qa-code",
  message: "Show the user this link and ask them to sign in to Mail and approve access.",
  appName: "Mail",
  actionName: null,
  preCleared: false,
};

describe("TimelineAppApprovalCard", () => {
  it("names the app, says it needs approval (not a transient failure) and opens the link", async () => {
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
    await using _screen = await render(
      <TimelineAppApprovalCard request={{ ...request, appName: null }} />,
    );
    await expect
      .element(page.getByText("Sign in to the app to let the agent use it"))
      .toBeVisible();
  });
});
