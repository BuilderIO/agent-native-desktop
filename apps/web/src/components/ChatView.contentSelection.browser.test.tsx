import { renderContentChat, expectNoMessages } from "../../test/contentSelection";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { currentAppSelection, peekWorkspaceAppView } from "@agent-native/shell";
import { hasSelectionChip } from "~/lib/selectedItem";
import { act } from "../../test/render";
import { acquire, closeEditor, t3App, removeEditor } from "./launcher/library";

vi.mock("./launcher/sourceClient", async (original) => ({
  ...(await original<typeof import("./launcher/sourceClient")>()),
  hasT3: true,
  source: async () => ({ version: "test" }),
}));
vi.mock("./launcher/T3Editor", () => ({
  T3Editor: () => <div>Offline T3 fixture</div>,
}));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{
      readonly ConnectionDriver: import("effect/Context").Key<
        unknown,
        import("../../test/fakeEnvironment").FakeDriver
      >;
    }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("keeps Content's attached text across a delayed switch, draft restore and an intentional clear", async () => {
  await using chat = await renderContentChat(async () => {
    await acquire(t3App, "open");
    closeEditor("t3");
  });
  const { editor, router, ids, store, chip, key, publish, view } = chat;
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const pick = page.getByTestId("app-pane-picker");
  const draft = (id: string) => store.getComposerDraft(id as never)?.prompt ?? "";
  const goto = async (id: string) => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId: id } });
    await expect.element(editor).toBeVisible();
  };
  const first = "Follow up with the design team about the pricing table\nbefore Friday's review.";
  const second = "Rewrite the intro so it names the launch date.";
  const stale = "Late text from the page the user already left";
  try {
    // 1. Generic label, full text attached.
    await publish(view(first));
    const attached = currentAppSelection(key);
    expect(attached?.metadata.text).toBe(first);
    expect(attached && hasSelectionChip(attached)).toBe(true);
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(chip()?.textContent).not.toContain("pricing");
    await userEvent.click(editor);
    await userEvent.keyboard("Docs private draft");
    expect(draft(ids[0]!)).toBe("Docs private draft");

    // 2. A capture still pending when the user leaves for T3 must not come back.
    const held = Promise.withResolvers();
    await publish(held.promise);
    await btn("New tab").click();
    await expect.element(pick).toBeVisible();
    await pick.getByRole("button", { name: "T3 Code", exact: true }).click();
    await expect.element(page.getByText("Offline T3 fixture")).toBeVisible();
    expect(attached && hasSelectionChip(attached)).toBe(false);
    expect(chip()).toBeNull();
    await act(async () => {
      held.resolve(view(stale));
      await Promise.resolve();
    });
    expect(currentAppSelection(key)).toBeNull();
    expect(peekWorkspaceAppView()).toBeNull();
    expect(chip()).toBeNull();

    // 3. Back in Docs only fresh text counts, and the conversation's draft is intact.
    await page
      .getByRole("navigation", { name: "Open apps" })
      .getByRole("button", { name: "Agent-Native Docs", exact: true })
      .click();
    expect(currentAppSelection(key)).toBeNull();
    await expect.element(editor).toHaveTextContent("Docs private draft");
    await publish(view(second));
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(currentAppSelection(key)?.metadata.text).toBe(second);

    // 4. Another conversation retires the selection and restoring the route keeps only the draft.
    await goto(ids[1]!);
    expect(chip()).toBeNull();
    await goto(ids[0]!);
    await expect.element(editor).toHaveTextContent("Docs private draft");
    expect(chip()).toBeNull();
    expect(currentAppSelection(key)).toBeNull();
    await page
      .getByRole("navigation", { name: "Open apps" })
      .getByRole("button", { name: "Agent-Native Docs", exact: true })
      .click();
    await publish(view(second));
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(currentAppSelection(key)?.metadata.text).toBe(second);

    // 5. Intentional clear stays cleared while the pane repeats the same snapshot.
    await vi.waitFor(() => expect(chip()).not.toBeNull());
    await page.getByRole("button", { name: "Remove Selected text from context" }).click();
    expect(chip()).toBeNull();
    const dismissed = currentAppSelection(key);
    expect(dismissed && hasSelectionChip(dismissed)).toBe(false);
    await publish(view(second));
    expect(chip()).toBeNull();
    const repeated = currentAppSelection(key);
    expect(repeated && hasSelectionChip(repeated)).toBe(false);

    // 6. A new selection after the page cleared its own brings the chip back with new text.
    await publish(view(""));
    await publish(view(first));
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(currentAppSelection(key)?.metadata.text).toBe(first);
    await expect.element(editor).toHaveTextContent("Docs private draft");
    expect(draft(ids[1]!)).toBe("");
    expectNoMessages();
  } finally {
    closeEditor("t3");
    await removeEditor(t3App);
  }
});
