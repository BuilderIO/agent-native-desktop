import { renderContentChat, expectNoMessages } from "../../test/contentSelection";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { currentAppSelection, selectedWorkspaceAppKey, shellAppKey } from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rememberThreadLayout } from "~/appChatStore";
import { appViewContextForSend } from "~/lib/appViewContext";
import { selectedItemForSend } from "~/lib/selectedItem";
import { waitForThreadShell } from "~/state/entities";
import { ENVIRONMENT_ID, launchFakeThread, threadWithHistory } from "../../test/fakeEnvironment";
import { act } from "../../test/render";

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

it("keeps an unchanged Docs selection dismissed across Recent visits until the user reselects it", async () => {
  await using chat = await renderContentChat();
  const { editor, store, chip, entry, entries, key, publish, view } = chat;
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const text = "Rewrite the intro so it names the launch date.";
  // Recent remounts the composer while the guest keeps its native selection.
  const mail = entries.find((e) => e.displayName === "Mail")!;
  const savedChat = async (name: string, app: typeof entry, prompt: string) => {
    const thread = threadWithHistory(name, 1);
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
    const scope = scopedThreadKey(threadRef);
    const tab = `workspace:${shellAppKey(app)}` as const;
    await act(() => {
      rememberThreadLayout(scope, { tabs: [tab], active: tab, chat: true });
      launchFakeThread(thread);
      store.setPrompt(threadRef, prompt);
    });
    expect(await waitForThreadShell(threadRef)).toBe(true);
    const row = page
      .getByRole("button", { name: new RegExp("^Thread " + name + "\\b") })
      .and(page.getByTestId("sidebar-row-slim"));
    await expect.element(row).toBeVisible();
    return {
      scope,
      async open() {
        await row.click();
        await expect.element(row).toHaveAttribute("aria-current", "page");
        await expect.element(editor).toHaveTextContent(prompt);
        await vi.waitFor(() => expect(selectedWorkspaceAppKey()).toBe(shellAppKey(app)));
      },
    };
  };
  const docsChat = await savedChat("saved-docs", entry, "Draft for Docs");
  const mailChat = await savedChat("saved-mail", mail, "Draft for Mail");
  // The sidebar guards newly arrived rows against unintended presses for 500 ms.
  clock.mockReturnValue(500);
  await docsChat.open();
  await publish(view(text));
  const docsPayload = () =>
    appViewContextForSend("Summarize", null, docsChat.scope, new Set(), {
      selectedItem: selectedItemForSend(docsChat.scope),
    })?.record.payload;
  const selection = selectedItemForSend(docsChat.scope);
  expect(selection?.metadata.text).toBe(text);
  await page.getByRole("button", { name: "Remove Selected text from context" }).click();
  expect(selectedItemForSend(docsChat.scope)).toBeNull();
  for (let visit = 0; visit < 2; visit++) {
    await mailChat.open();
    expect(chip()).toBeNull();
    expect(selectedItemForSend(mailChat.scope)).toBeNull();
    await docsChat.open();
    await publish(view(text));
    expect(currentAppSelection(key)).toBe(selection);
    expect(chip()).toBeNull();
    expect(selectedItemForSend(docsChat.scope)).toBeNull();
    expect(docsPayload()).toMatchObject({ appId: "content", selection: "" });
  }
  await publish(view(""));
  await publish(view(text));
  expect(docsPayload()).toMatchObject({
    appId: "content",
    selection: expect.stringContaining(text),
  });
  expect(chip()?.textContent?.trim()).toBe("Selected text");
  expectNoMessages();
});

it("leaves every sidebar control clickable while an app pane is open", async () => {
  await using _chat = await renderContentChat();
  const sidebar = document.querySelector<HTMLElement>("[data-slot='sidebar-container']")!;
  const box = sidebar.getBoundingClientRect();
  const controls = [...sidebar.querySelectorAll<HTMLElement>("button, a")].filter(
    (el) => el.getBoundingClientRect().width > 0,
  );
  expect(controls.length).toBeGreaterThan(3);
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    // Hover-revealed row actions are covered by their own row, never by anything outside the sidebar.
    expect(sidebar.contains(hit), el.outerHTML.slice(0, 120)).toBe(true);
  }
  // Electron turns every drag rectangle into a native hole in the page, so none may overlap the sidebar.
  const overlapping = [...document.querySelectorAll<HTMLElement>("*")].filter((el) => {
    if (sidebar.contains(el) || el.contains(sidebar)) return false;
    const style = getComputedStyle(el);
    if (style.getPropertyValue("-webkit-app-region") !== "drag" || style.visibility === "hidden")
      return false;
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.left < box.right &&
      r.right > box.left &&
      r.top < box.bottom &&
      r.bottom > box.top
    );
  });
  expect(overlapping.map((el) => el.className)).toEqual([]);
});
