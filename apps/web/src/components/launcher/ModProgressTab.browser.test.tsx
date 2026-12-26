import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { markChatTabClosed, rememberAppLaunch, rememberThreadLayout } from "~/appChatStore";
import {
  forgetThreadTab,
  threadSelection,
  useLauncherThreads,
  visitThreadTabs,
} from "~/launcherThreadTabs";
import {
  activeEditorChat,
  closeEditor,
  liveTab,
  rememberNativeInstall,
  setEditor,
} from "./library";
import { openModChat } from "./modAppChat";

const { source, focus } = vi.hoisted(() => ({
  source: vi.fn(async () => ({})),
  focus: vi.fn(),
}));
vi.mock("./sourceClient", async (load) => ({
  ...(await load<typeof import("./sourceClient")>()),
  source,
  hasSource: true,
}));
vi.mock("~/lib/focusComposerOnceVisible", () => ({ focusComposerOnceVisible: focus }));
vi.mock("~/state/environments", async (load) => ({
  ...(await load<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

function progress(name: string, id: string, onRoute?: (key: string) => void) {
  const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make(name) };
  const key = scopedThreadKey(ref);
  const navigate = vi.fn(async () => {
    expect(threadSelection.shortcut).toBe(key);
    threadSelection.current = key;
    onRoute?.(key);
  });
  const router = { navigate } as unknown as AnyRouter;
  return {
    key,
    navigate,
    open: () => openModChat(router, ref, { progressFor: id }),
    [Symbol.dispose]() {
      threadSelection.current = null;
      setEditor(null);
      useLauncherThreads.setState(new Map(), true);
      vi.clearAllMocks();
    },
  };
}

it.each(["ghostty", "zed", "zen"])(
  "restores the saved %s controls on progress and return without launching or focusing",
  async (id) => {
    using link = progress(id, id);
    const { key, navigate, open } = link;
    rememberNativeInstall(id, "1");
    rememberAppLaunch(key, { editor: id });
    const tab = `editor:${id}` as const;
    rememberThreadLayout(key, { active: tab, tabs: ["editor:t3", tab], chat: false });
    try {
      await open();
      expect(activeEditorChat()).toBe(id);
      expect(liveTab(id)).toMatchObject({ url: "", version: "1" });
      const first = liveTab(id);
      setEditor(null);
      threadSelection.current = null;
      await open();
      expect(activeEditorChat()).toBe(id);
      expect(liveTab(id)).toBe(first);
      expect(useLauncherThreads.getState().get(key)).toMatchObject({
        tabs: ["editor:t3", tab],
        chat: true,
      });
      expect(navigate).toHaveBeenCalledTimes(2);
      expect(threadSelection.shortcut).toBeNull();
      expect(source).not.toHaveBeenCalled();
      expect(focus).not.toHaveBeenCalled();
    } finally {
      closeEditor(id);
    }
  },
);

it.each([
  "missing",
  "closed tab",
  "hidden",
  "different app",
  "different launch",
  "uninstalled",
  "web",
  "left",
  "closed chat",
])("does not restore or launch an app on progress when %s", async (reason) => {
  const id = reason === "web" ? "squoosh" : reason === "uninstalled" ? "lapce" : "zed";
  const tab = `editor:${id}` as const;
  const layout = { active: tab, tabs: [tab], chat: true };
  using link = progress(reason, id, (key) => {
    if (reason === "left") threadSelection.current = "local:elsewhere";
    if (reason === "closed tab") {
      visitThreadTabs(key, layout);
      forgetThreadTab(key, tab);
    }
  });
  const { key, navigate, open } = link;
  if (reason !== "uninstalled") rememberNativeInstall(id, "1");
  rememberAppLaunch(key, { editor: reason === "different launch" ? "other" : id });
  if (reason !== "missing") rememberThreadLayout(key, layout);
  if (reason === "closed chat") markChatTabClosed(key);
  if (reason === "hidden") visitThreadTabs(key, { ...layout, active: null, hiddenTab: tab });
  if (reason === "different app")
    visitThreadTabs(key, { ...layout, active: "editor:t3", tabs: [tab, "editor:t3"] });
  await open();
  expect(navigate).toHaveBeenCalledTimes(reason === "closed chat" ? 0 : 1);
  expect(activeEditorChat()).toBeNull();
  expect(threadSelection.shortcut).toBeNull();
  expect(source).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
});
