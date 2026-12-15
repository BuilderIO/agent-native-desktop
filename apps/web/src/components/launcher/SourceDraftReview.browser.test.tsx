import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { setEditor } from "./library";
import { rememberSourceDraft } from "./sourceTurn";
import { SourceTurnStatus } from "./SourceTurnStatus";
import "~/index.css";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: true, source }));
it("offers only a completed clean-start turn, checks the patch again, and keeps applying after leaving chat", async () => {
  const workspace = "/managed/figcraft";
  const id = "figcraft";
  const patch =
    "diff --git a/web.ts b/web.ts\n--- a/web.ts\n+++ b/web.ts\n@@ -1 +1 @@\n-old\n+new\n";
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch))),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
  const building = Promise.withResolvers<{ applied: boolean }>();
  const file = "web/__snapshots__/Menu.test.tsx.snap";
  const updated = vi.fn();
  window.addEventListener("launcher-source-updated", updated);
  setEditor(id, true, { source: workspace });
  try {
    source
      .mockResolvedValueOnce({ draftDigest: "" })
      .mockResolvedValueOnce({ draftDigest: digest })
      .mockRejectedValueOnce(
        new Error(`Only regular source files in web/ can be edited (${file} is not allowed).`),
      )
      .mockResolvedValueOnce({ patch: "stale" })
      .mockResolvedValueOnce({ patch })
      .mockReturnValueOnce(building.promise);
    await rememberSourceDraft(workspace, "turn");
    const view = (completed: boolean, pending = false) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <SourceTurnStatus
          workspace={workspace}
          messageId="turn"
          pending={pending}
          settled
          completed={completed}
          failed={false}
        />
      </GTProvider>
    );
    await using screen = await render(view(false, true));
    const review = screen.getByRole("button", { name: "Review changes" });
    expect(review.query()).toBeNull();
    await screen.rerender(view(false));
    await expect
      .element(screen.getByText("Source changes detected. Review before building."))
      .toBeVisible();
    expect(review.query()).toBeNull();
    await screen.rerender(view(true));
    await expect.element(review).toBeEnabled();
    expect(source).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Source changes detected. Review before building.").query()).toBeNull();
    await review.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByRole("alert").element().textContent).toContain(file);
    expect(page.getByRole("dialog").query()).toBeNull();
    await review.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Your edits changed. Review them again before building.");
    expect(page.getByRole("dialog").query()).toBeNull();
    await review.click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    expect(source).toHaveBeenLastCalledWith({
      action: "editorApplyDraft",
      id,
      workspace,
      reviewedPatch: patch,
    });
    setEditor(null);
    expect(updated).not.toHaveBeenCalled();
    building.resolve({ applied: true });
    await vi.waitFor(() => expect(updated).toHaveBeenCalledOnce());
  } finally {
    window.removeEventListener("launcher-source-updated", updated);
    setEditor(null);
    building.resolve({ applied: false });
  }
});
