import { renderContentChat, expectNoMessages } from "../../test/contentSelection";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  currentAppSelection,
  openWorkspaceApp,
  selectedWorkspaceAppKey,
  shellAppKey,
} from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rememberThreadLayout } from "~/appChatStore";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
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

// Electron hands a focused <webview> the keyboard the way a browser hands an iframe it: the shell window blurs.
async function recentRowsBesideFocusedGuest(chat: Awaited<ReturnType<typeof renderContentChat>>) {
  const { entries, store } = chat;
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:4px;height:4px;border:0";
  document.body.append(frame);
  const shownGuest = () => {
    const guest = document.querySelector<HTMLElement>("[data-workspace-app]:not([inert]) webview");
    if (!guest) throw new Error("No app guest is shown");
    Object.defineProperty(guest, "focus", { configurable: true, value: () => frame.focus() });
    return guest;
  };
  const recent = async (name: string, tab: LauncherTabKey) => {
    const thread = threadWithHistory(name, 1);
    const threadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
    const scope = scopedThreadKey(threadRef);
    await act(() => {
      rememberThreadLayout(scope, { tabs: [tab], active: tab, chat: true });
      launchFakeThread(thread);
      store.setPrompt(threadRef, `Draft for ${name}`);
    });
    expect(await waitForThreadShell(threadRef)).toBe(true);
    const row = page
      .getByRole("button", { name: new RegExp("^Thread " + name + "\\b") })
      .and(page.getByTestId("sidebar-row-slim"));
    await expect.element(row).toBeVisible();
    return { row, scope };
  };
  const appTab = (appName: string) => {
    const app = entries.find((e) => e.displayName === appName)!;
    return `workspace:${shellAppKey(app)}` as const;
  };
  /** Clicks a row like a person, with the shown app's guest holding the keyboard. */
  const clickWithGuestFocused = async (
    row: Awaited<ReturnType<typeof recent>>["row"],
    duringPress?: (guest: HTMLElement) => void,
  ) => {
    const guest = shownGuest();
    guest.focus();
    expect(document.activeElement).toBe(frame);
    if (duringPress)
      document.addEventListener("pointerdown", () => duringPress(guest), {
        capture: true,
        once: true,
      });
    // A human press lasts long enough for the shell to paint and hand the keyboard back to the guest.
    await row.click({ delay: 150 });
    await expect.element(row).toHaveAttribute("aria-current", "page");
  };
  const arm = () => {
    // The sidebar guards newly arrived rows against unintended presses for 500 ms.
    clock.mockReturnValue(500);
  };
  return {
    recent,
    appTab,
    arm,
    clickWithGuestFocused,
    [Symbol.dispose]: () => {
      clock.mockRestore();
      frame.remove();
    },
  };
}

// regression: with an app's webview holding the keyboard, every sidebar row click did nothing
it("opens a Recent app row on the first click while an app guest keeps taking the keyboard back", async () => {
  await using chat = await renderContentChat();
  using rows = await recentRowsBesideFocusedGuest(chat);
  const calendar = await rows.recent("click-calendar", rows.appTab("Calendar"));
  const mail = await rows.recent("click-mail", rows.appTab("Mail"));
  rows.arm();
  const open = async (
    target: typeof calendar,
    appName: string,
    duringPress?: (guest: HTMLElement) => void,
  ) => {
    await rows.clickWithGuestFocused(target.row, duringPress);
    const app = chat.entries.find((e) => e.displayName === appName)!;
    await vi.waitFor(() => expect(selectedWorkspaceAppKey()).toBe(shellAppKey(app)));
  };

  // Docs, then Calendar, are open beside their chat with the keyboard in their guest.
  await open(calendar, "Calendar");
  await open(mail, "Mail");
  await open(calendar, "Calendar");
  // The app reloads while the row is pressed, as a guest that is still setting up does.
  await open(mail, "Mail", (guest) => guest.dispatchEvent(new Event("dom-ready")));
});

// regression: Docs guest focused -> Recent T3 (a native view, not a webview) stayed on Docs, and Mail after it too
it("leaves a focused app guest for the native T3 Recent, then for another app", async () => {
  await using chat = await renderContentChat();
  using rows = await recentRowsBesideFocusedGuest(chat);
  const t3 = await rows.recent("click-t3", "editor:t3");
  const mail = await rows.recent("after-t3-mail", rows.appTab("Mail"));
  rows.arm();

  await rows.clickWithGuestFocused(t3.row);
  // T3 draws in a native view, so the app pane is released for it rather than swapped to another guest.
  await vi.waitFor(() => expect(selectedWorkspaceAppKey()).toBeNull());
  expect(useLauncherThreads.getState().get(t3.scope)?.active).toBe("editor:t3");

  // Back to Docs with its guest holding the keyboard, then on to Mail.
  await act(() => openWorkspaceApp(chat.entry, "panel"));
  await rows.clickWithGuestFocused(mail.row);
  const mailApp = chat.entries.find((e) => e.displayName === "Mail")!;
  await vi.waitFor(() => expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mailApp)));
});
