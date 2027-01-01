import { figcraftActions } from "./figcraftActions";
import { createElement } from "react";
import { act, fakeTimers, render } from "../../../test/render";
import { EditorChartReadRequest, EditorChartReadResult } from "@t3tools/contracts/agentNativeApps";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createShownChats } from "../preview/shownChats";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { assistantDiscussionThreadPrefix } from "@t3tools/shared/alwaysOnPolicy";
import * as Schema from "effect/Schema";
import { bindSelectedItem } from "~/lib/selectedItem";
import {
  currentAppDocument,
  reportWorkspaceAppError,
  useWorkspaceAppError,
  currentAppSelection,
  dismissAppSelection,
  registerAppCaptureTarget,
  registerWorkspaceAppAssistantMentions,
} from "@agent-native/shell";
import { describe, expect, it, vi } from "vite-plus/test";
import { appViewContextForSend } from "~/lib/appViewContext";
import {
  attachEditorBridge,
  canvasPost,
  runCanvasPost,
  editVisibleSelection,
  editorForSend,
  editorScene,
  createVisibleContent as createVisibleContentResult,
  readVisibleScene,
  setVisibleBackground,
  updateVisibleScene,
  grantSelectedChartRead,
  readSelectedChart,
} from "./editorBridge";
import { subscribeSnapShotComposerFocus } from "~/lib/desktopSnapShot";
import { registerMenuAction } from "~/shortcuts/dispatcher";
import {
  acquire,
  activeEditorChat,
  closeEditor,
  editors,
  removeEditor,
  revealEditorChat,
  setAppPaneHidden,
  setPickerOpen,
  showModListing,
  toggleDrawer,
  setEditor,
  toggleEditorChat,
  toggleMod,
} from "./library";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { requestConfirmDialog } from "~/confirmDialog";

const ensure = vi.hoisted(() => {
  const ensure = vi.fn(async (id: string, _mode: string) => ({
    url: location.protocol + "//" + id + ".artcraft.invalid/",
    version: "1",
    checkedAt: 1,
  }));
  vi.stubGlobal("launcherPackages", { ensure, remove: async () => {} });
  return ensure;
});

vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

it("does not attach a PhotoCraft image port to a lookalike origin", () => {
  const postMessage = vi.fn();
  const guest = { postMessage } as unknown as Window;
  expect(
    attachEditorBridge(
      guest,
      "photocraft",
      "PhotoCraft",
      location.protocol + "//photocraft.artcraft.invalid.example/",
    ),
  ).toBeUndefined();
  expect(postMessage).not.toHaveBeenCalled();
});

const decodeChartRead = Schema.decodeSync(EditorChartReadResult);
const decodeChartRequest = Schema.decodeSync(EditorChartReadRequest);
const target = "12345678-abcd-4000-8012-123456789012";
const edit = {
  operation: "editSelection",
  name: "Hero",
  opacity: 0.4,
  target,
  confirm: false,
} as const;
const visible = () => true;
// Most create checks only care whether the content landed.
const createVisibleContent = (...args: Parameters<typeof createVisibleContentResult>) =>
  createVisibleContentResult(...args).then((result) => result.applied);
type MentionDelivery = {
  bindCanvas?: (threadId: string) => boolean;
  response: { send(text: string): void; stopRequested?: AbortSignal };
};

it.each(["figcraft", "photocraft", "photo-copy-1"])(
  "edits only the live selected document in %s side chat",
  async (id) => {
    const app = id.startsWith("photo-copy-") ? "photocraft" : id;
    const delivered: unknown[] = [];
    let port!: MessagePort;
    const guest = {
      postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
        port = ports[0]!;
        port.onmessage = ({ data }) => {
          if (data.type === "editSelection") {
            delivered.push(data);
            port.postMessage({ type: "editResult", id: data.id, ok: true }, []);
          }
        };
      },
    } as unknown as Window;
    const detach = attachEditorBridge(
      guest,
      id,
      app,
      location.protocol + "//" + app + ".artcraft.invalid/",
    )!;
    let unbind: (() => void) | undefined;
    const frame = document.createElement("div");
    document.body.append(frame);
    const showFrame = () =>
      registerAppCaptureTarget({
        key: "editor:" + id,
        appId: id,
        appName: app,
        token: "mounted",
        kind: "editor-frame",
        getElement: () => frame,
      });
    let hideFrame = showFrame();
    const select = async (doc: string, token: string) => {
      port.postMessage(
        {
          type: "selection",
          item: {
            id: "2",
            documentId: doc,
            kind: "layer",
            title: "Cover",
            metadata: { count: 1, editTarget: token },
          },
        },
        [],
      );
      await vi.waitFor(() => expect(currentAppSelection("editor:" + id)?.documentId).toBe(doc));
      unbind?.();
      unbind = bindSelectedItem("side-chat", currentAppSelection("editor:" + id)!);
    };
    try {
      setEditor(id, true);
      await select("a", target);
      if (app === "photocraft")
        expect(await editVisibleSelection({ ...edit, fill: "#800080" }, visible)).toEqual({
          applied: false,
          reason: "input-refused",
        });
      expect(await editVisibleSelection(edit, () => false)).toEqual({
        applied: false,
        reason: "frame-hidden",
      });
      toggleEditorChat();
      expect(await editVisibleSelection(edit, visible)).toEqual({
        applied: false,
        reason: "frame-hidden",
      });
      setEditor("other", true);
      expect(await editVisibleSelection(edit, visible)).toEqual({
        applied: false,
        reason: "frame-hidden",
      });
      setEditor(id, true);
      const confirm = vi.mocked(requestConfirmDialog).mockClear();
      const supervised = { ...edit, confirm: true };
      setAppPaneHidden(true);
      hideFrame();
      expect(await editVisibleSelection(edit, visible)).toEqual({
        applied: false,
        reason: "frame-hidden",
      });
      expect(await editVisibleSelection(supervised, visible)).toEqual({
        applied: false,
        reason: "frame-hidden",
      });
      expect(confirm).not.toHaveBeenCalled();
      setAppPaneHidden(false);
      hideFrame = showFrame();
      confirm.mockImplementationOnce(async () => {
        hideFrame();
        hideFrame = showFrame();
        return true;
      });
      expect(await editVisibleSelection(supervised, visible)).toEqual({
        applied: false,
        reason: "capture-changed",
      });
      confirm.mockImplementationOnce(async () => {
        frame.hidden = true;
        return true;
      });
      expect(await editVisibleSelection(supervised, visible)).toEqual({
        applied: false,
        reason: "frame-hidden",
      });
      frame.hidden = false;
      expect(delivered).toEqual([]);
      confirm.mockClear();
      const decision = Promise.withResolvers<boolean>();
      confirm.mockReturnValueOnce(decision.promise);
      const pending = editVisibleSelection(supervised, visible);
      const duplicate = editVisibleSelection(supervised, visible);
      const concurrent = editVisibleSelection(edit, visible);
      decision.resolve(false);
      expect(await Promise.all([pending, duplicate, concurrent])).toEqual([
        { applied: false, reason: "dialog-declined" },
        { applied: false, reason: "dialog-busy" },
        { applied: false, reason: "dialog-busy" },
      ]);
      expect(confirm).toHaveBeenCalledOnce();
      expect(delivered).toEqual([]);
      vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
        await select("b", "12345678-abcd-4000-8012-123456789013");
        return true;
      });
      expect(await editVisibleSelection({ ...edit, confirm: true }, visible)).toEqual({
        applied: false,
        reason: "capture-changed",
      });
      expect(await editVisibleSelection(edit, visible)).toEqual({
        applied: false,
        reason: "guest-stale-target",
      });
      expect(delivered).toEqual([]);
      const fresh = currentAppSelection("editor:" + id)!.metadata.editTarget as string;
      const retry = { ...supervised, target: fresh };
      {
        using _clock = fakeTimers({ now: 0 });
        confirm.mockReset().mockImplementationOnce(async () => {
          vi.setSystemTime(51_000);
          return true;
        });
        expect(await editVisibleSelection(retry, visible)).toEqual({
          applied: false,
          reason: "grant-expired",
        });
        expect(delivered).toEqual([]);
      }
      confirm.mockClear().mockResolvedValueOnce(true);
      const approved = editVisibleSelection(retry, visible);
      const repeated = editVisibleSelection(retry, visible);
      expect(await Promise.all([approved, repeated])).toEqual([
        { applied: true },
        { applied: false, reason: "dialog-busy" },
      ]);
      expect(confirm).toHaveBeenCalledOnce();
      port.onmessage = null;
      {
        using _clock = fakeTimers();
        const unanswered = editVisibleSelection({ ...edit, target: fresh }, visible);
        await vi.advanceTimersByTimeAsync(5000);
        expect(await unanswered).toEqual({ applied: false, reason: "post-timeout" });
      }
      unbind?.();
      expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toEqual({
        applied: false,
        reason: "guest-stale-target",
      });
      expect(delivered).toEqual([
        expect.objectContaining({ name: "Hero", opacity: 0.4, target: fresh }),
      ]);
      if (app === "photocraft") {
        const key = "editor:" + id;
        for (const documentId of [null, "42", null, "bad"]) {
          port.postMessage({ type: "selection", documentId, item: null });
          await vi.waitFor(() =>
            expect(currentAppDocument(key)).toBe(documentId === "bad" ? undefined : documentId),
          );
          expect(currentAppSelection(key)).toBeNull();
          expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toEqual({
            applied: false,
            reason: "guest-stale-target",
          });
        }
      }
    } finally {
      hideFrame();
      frame.remove();
      setAppPaneHidden(false);
      unbind?.();
      detach();
      port.close();
      setEditor(null);
    }
    expect(currentAppSelection("editor:" + id)).toBeNull();
    expect(currentAppDocument("editor:" + id)).toBeUndefined();
  },
);

it("sends independent FigCraft menu choices and refuses a stale photo command after removal", async () => {
  const app = editors.find((entry) => entry.id === "figcraft")!;
  await acquire(app, "get");
  const received: unknown[] = [];
  let port!: MessagePort;
  const guest = {
    postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
      port = ports[0]!;
      port.onmessage = ({ data }) => received.push(data);
    },
  } as unknown as Window;
  const attach = () =>
    attachEditorBridge(
      guest,
      app.id,
      app.name,
      location.protocol + "//figcraft.artcraft.invalid/",
    )!;
  const checkActions = () =>
    vi.waitFor(() =>
      expect(received).toContainEqual({
        type: "figcraftActions",
        actions: expect.arrayContaining([
          ["photo-copy", "Edit copy in PhotoCraft", expect.any(String)],
          ["color-variants", "Preview color variant", expect.any(String)],
        ]),
      }),
    );
  let detach = attach();
  const check = (photoCopy: boolean, colorVariants: boolean) =>
    vi.waitFor(() =>
      expect(received).toContainEqual({ type: "figcraftMods", photoCopy, colorVariants }),
    );
  try {
    setEditor(app.id);
    await check(false, false);
    toggleMod(app.id, "color-variants", true);
    await check(false, true);
    toggleMod(app.id, "photo-copy", true);
    await check(true, true);
    port.postMessage({ type: "requestFigcraftActions" });
    await checkActions();
    detach();
    port.close();
    received.length = 0;
    detach = attach();
    await check(true, true);
    port.postMessage({ type: "requestFigcraftActions" });
    await checkActions();
    toggleMod(app.id, "photo-copy", false);
    await check(false, true);
    ensure.mockClear();
    const sendPhoto = () =>
      port.postMessage({
        type: "photo",
        file: new File(["png"], "copy.png", { type: "image/png" }),
      });
    sendPhoto();
    // A subsequent rejected mention is a barrier on the same MessagePort.
    port.postMessage({ type: "mention", mention: {}, id: 42 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 42, ok: false }));
    expect(ensure).not.toHaveBeenCalled();
    toggleMod(app.id, "photo-copy", true);
    sendPhoto();
    await vi.waitFor(() => expect(ensure).toHaveBeenCalledExactlyOnceWith("photocraft", "manual"));
  } finally {
    detach();
    port.close();
    setEditor(null);
    closeEditor(app.id);
    await removeEditor(app);
  }
});

function openOverlay(action: "open picker" | "open mods" | "open listing") {
  if (action === "open picker") {
    setPickerOpen(true);
    return () => setPickerOpen(false);
  }
  if (action === "open mods") {
    toggleDrawer();
    return toggleDrawer;
  }
  showModListing("workspace", "proposal", "figcraft");
  return () => showModListing("workspace");
}

it.each([
  ["figcraft", "reply"],
  ["photocraft", "reply"],
  ["photo-copy-1", "reply"],
  ["figcraft", "switch tabs"],
  ["figcraft", "switch chats"],
  ["figcraft", "late delivery"],
  ["figcraft", "leave during delivery"],
  ["figcraft", "hide pane"],
  ["figcraft", "open picker"],
  ["figcraft", "open mods"],
  ["figcraft", "open listing"],
  ["figcraft", "close listing chat"],
  ["figcraft", "hide chat"],
  ["figcraft", "return to page"],
] as const)("gates local agents in %s on explicit installation (%s)", async (id, action) => {
  const app = id.startsWith("photo-copy-") ? "photocraft" : id;
  const editor = editors.find((entry) => entry.id === app)!;
  await acquire(editor, "get");
  const deliver = vi.fn(async () => true);
  const stop = registerWorkspaceAppAssistantMentions({
    environmentId: EnvironmentId.make("local"),
    editorsOnly: true,
    assistants: [],
    canvasApps: new Set([app]),
    canvasProviders: new Set(["codex"]),
    editorRecipients: [
      { name: "Other", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
      { name: "Local", handle: "editor-codex", editorProvider: ProviderInstanceId.make("codex") },
    ],
    deliver,
  });
  let port!: MessagePort;
  const received: unknown[] = [];
  const guest = {
    postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
      port = ports[0]!;
      port.onmessage = ({ data }) => received.push(data);
    },
  } as unknown as Window;
  const detach = attachEditorBridge(
    guest,
    id,
    id,
    location.protocol + "//" + app + ".artcraft.invalid/",
  )!;
  const mention = {
    handle: "editor-codex",
    prompt: "What color?",
    source: app === "figcraft" ? "session:7:3:pin" : "session:7:layer-2",
    ...(app === "figcraft" && { pin: { documentId: "7", page: "3", x: 40, y: 20 } }),
    deliveryId: "post",
  };
  try {
    setEditor(id);
    const empty = { type: "assistants", assistants: [] };
    const roster = {
      type: "assistants",
      assistants: [
        ...(app === "figcraft" ? [] : [{ name: "Other", handle: "editor-pi" }]),
        { name: "Local", handle: "editor-codex" },
      ],
    };
    await vi.waitFor(() => expect(received).toContainEqual(empty));
    expect(received).not.toContainEqual(roster);
    await vi.waitFor(() => expect(received.at(-1)).toEqual(empty));
    port.postMessage({ type: "mention", mention: { ...mention, deliveryId: "off" }, id: 0 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 0, ok: false }));
    toggleMod(app, "agent-mentions", true);
    await vi.waitFor(() => expect(received.at(-1)).toEqual(roster));
    expect(deliver).not.toHaveBeenCalled();
    port.postMessage({ type: "canvas", target, documentId: "7", page: "3" });
    if (app === "photocraft") {
      port.postMessage({ type: "mention", mention, id: 1 });
      await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 1, ok: false }));
      port.postMessage({
        type: "selection",
        documentId: "7",
        item: {
          id: "2",
          documentId: "7",
          title: "Violet",
          kind: "layer",
          metadata: { count: 1 },
        },
      });
    }
    deliver.mockResolvedValueOnce(false);
    port.postMessage({ type: "mention", mention, id: 5 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 5, ok: false }));
    expect(deliver).toHaveBeenCalledTimes(1);
    deliver.mockClear();
    if (action === "late delivery" || action === "leave during delivery") {
      const chats = createShownChats();
      const show = (thread: string) =>
        chats.show(scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(thread)));
      setEditor(id, true);
      show("chat");
      const pending = Promise.withResolvers<boolean>();
      deliver.mockReturnValueOnce(pending.promise);
      port.postMessage({ type: "mention", mention, id: 2 });
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce());
      const first = (deliver.mock.calls[0] as unknown as [string, string, MentionDelivery])[2];
      if (action === "late delivery") {
        port.postMessage({ type: "mention", mention: { ...mention, deliveryId: "second" }, id: 3 });
        await vi.waitFor(() =>
          expect(received).toContainEqual({ type: "result", id: 3, ok: true }),
        );
        const second = (deliver.mock.calls[1] as unknown as [string, string, MentionDelivery])[2];
        expect(second.bindCanvas?.("other-chat")).toBe(true);
        expect(canvasPost("assistant-discussion-mention:other-chat:second")?.app).toBe(app);
      } else show("other-chat");
      const accepted = first.bindCanvas?.("chat");
      pending.resolve(accepted === true);
      await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 2, ok: false }));
      show("other-chat");
      show("chat");
      expect(canvasPost("assistant-discussion-mention:chat:post")).toBeUndefined();
      return;
    }
    if (action === "close listing chat") {
      setEditor(id, true);
      showModListing("workspace", "proposal", id);
      toggleEditorChat();
      expect(activeEditorChat()).toBeNull();
    }
    port.postMessage({ type: "mention", mention, id: 2 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 2, ok: true }));
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      app,
      "editor:" + id,
      expect.objectContaining({
        editorProvider: "codex",
        prompt: expect.stringContaining("What color?"),
      }),
    );
    const { response, bindCanvas } = (
      deliver.mock.calls[0] as unknown as [string, string, MentionDelivery]
    )[2];
    if (action === "close listing chat") revealEditorChat();
    else setEditor(id, true);
    bindCanvas?.("chat");
    const messageId = "assistant-discussion-mention:chat:post";
    expect(canvasPost(messageId)?.app).toBe(app);
    expect(canvasPost(messageId + "-later")).toBeUndefined();
    if (app === "photocraft") port.postMessage({ type: "selection", documentId: "7", item: null });
    port.postMessage({ type: "mention", mention, id: 4 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 4, ok: false }));
    if (app === "photocraft") {
      // The duplicate result above is a barrier for the preceding deselection.
      expect(canvasPost(messageId)?.app).toBe(app);
      port.postMessage({ type: "selection", documentId: "8", item: null });
      await vi.waitFor(() => expect(canvasPost(messageId)).toBeUndefined());
    }
    if (
      action === "switch chats" ||
      action === "switch tabs" ||
      action === "open picker" ||
      action === "open mods" ||
      action === "open listing" ||
      action === "hide pane" ||
      action === "hide chat"
    ) {
      port.postMessage({ type: "mention", mention: { ...mention, deliveryId: "second" }, id: 5 });
      await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 5, ok: true }));
      const second = (deliver.mock.calls[1] as unknown as [string, string, MentionDelivery])[2];
      expect(canvasPost(messageId)).toBeUndefined();
      second.bindCanvas?.("other-chat");
      const secondId = "assistant-discussion-mention:other-chat:second";
      expect(canvasPost(secondId)?.app).toBe(app);
      if (action === "switch chats") {
        const chats = createShownChats();
        const show = (thread: string) =>
          chats.show(scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(thread)));
        show("chat");
        show("other-chat");
        expect(canvasPost(messageId)).toBeUndefined();
        expect(canvasPost(secondId)?.app).toBe(app);
        show("chat");
      } else if (action === "switch tabs") setEditor("photocraft", true);
      else if (action === "open picker" || action === "open mods" || action === "open listing") {
        const dismiss = openOverlay(action);
        dismiss();
        expect(canvasPost(secondId)).toBeUndefined();
        const close = openOverlay(action);
        try {
          port.postMessage({
            type: "mention",
            mention: { ...mention, deliveryId: "covered" },
            id: 9,
          });
          await vi.waitFor(() =>
            expect(received).toContainEqual({ type: "result", id: 9, ok: false }),
          );
          expect(deliver).toHaveBeenCalledTimes(2);
        } finally {
          close();
        }
        expect(canvasPost(secondId)).toBeUndefined();
      } else if (action === "hide pane") setAppPaneHidden(true);
      else setEditor(id, false);
      setEditor(id, true);
      setAppPaneHidden(false);
      expect(canvasPost(messageId)).toBeUndefined();
      expect(canvasPost(secondId)).toBeUndefined();
      return;
    }
    if (app === "figcraft") {
      port.postMessage({ type: "canvas", target, documentId: "7", page: "4" });
      await vi.waitFor(() => expect(canvasPost(messageId)).toBeUndefined());
      port.postMessage({ type: "canvas", target, documentId: "7", page: "3" });
    }
    if (action !== "reply") {
      port.postMessage({ type: "stopMention", deliveryId: "post" });
      await vi.waitFor(() => expect(response.stopRequested?.aborted).toBe(true));
      setEditor(id, true);
      expect(canvasPost(messageId)).toBeUndefined();
      return;
    }
    response.send("It is **85%** of `240x240`.");
    response.send("Duplicate answer");
    expect(canvasPost(messageId)).toBeUndefined();
    await vi.waitFor(() =>
      expect(received).toContainEqual({
        type: "reply",
        deliveryId: "post",
        text: "It is 85% of 240x240.",
      }),
    );
    received.length = 0;
    toggleMod(app, "agent-mentions", false);
    await vi.waitFor(() => expect(received).toContainEqual(empty));
    port.postMessage({ type: "mention", mention: { ...mention, deliveryId: "stale" }, id: 3 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 3, ok: false }));
    expect(deliver).toHaveBeenCalledTimes(1);
  } finally {
    detach();
    stop();
    port.close();
    setEditor(null);
    closeEditor(app);
    await removeEditor(editor);
  }
});

const setupActions = [
  "dismiss",
  "connect",
  "close",
  "change page",
  "open picker",
  "open mods",
  "open listing",
  "switch chats",
  "unsupported",
] as const;
it.each(setupActions)(
  "keeps a FigCraft post tied to the setup that opened it (%s)",
  async (action) => {
    const app = editors.find((entry) => entry.id === "figcraft")!;
    await acquire(app, "get");
    const deliver = vi.fn(async () => true);
    const environmentId = EnvironmentId.make("local");
    let stop = registerWorkspaceAppAssistantMentions({ environmentId, assistants: [], deliver });
    let port!: MessagePort;
    const received: unknown[] = [];
    const guest = {
      postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
        port = ports[0]!;
        port.onmessage = ({ data }) => received.push(data);
      },
    } as unknown as Window;
    const detach = attachEditorBridge(
      guest,
      app.id,
      app.id,
      location.protocol + "//figcraft.artcraft.invalid/",
    )!;
    try {
      setEditor(app.id, true);
      toggleMod(app.id, "agent-mentions", true);
      await vi.waitFor(() =>
        expect(received).toContainEqual({
          type: "assistants",
          assistants: [{ name: "Agent", handle: "connect-agent" }],
        }),
      );
      port.postMessage({ type: "canvas", target, documentId: "7", page: "3" });
      const mention = {
        handle: "connect-agent",
        deliveryId: "once",
        source: "session:7:3:pin",
        pin: { documentId: "7", page: "3", x: 40, y: 20 },
        prompt: "How many swatches?",
      };
      port.postMessage({ type: "mention", mention, id: 1 });
      await vi.waitFor(() => expect(readConnectAi()?.appId).toBe(app.id));
      const setup = readConnectAi();
      expect(deliver).not.toHaveBeenCalled();
      if (action === "dismiss") closeConnectAi();
      if (action === "switch chats") {
        const chats = createShownChats();
        const show = (thread: string) =>
          chats.show(scopeThreadRef(environmentId, ThreadId.make(thread)));
        show("chat");
        show("other-chat");
        show("chat");
      }
      if (action === "open picker" || action === "open mods" || action === "open listing") {
        const close = openOverlay(action);
        close();
      }
      if (action === "close") detach();
      if (action === "change page") {
        port.postMessage({ type: "canvas", target, documentId: "7", page: "4" });
        await vi.waitFor(() =>
          expect(received).toContainEqual({ type: "result", id: 1, ok: false }),
        );
      }
      const instance = ProviderInstanceId.make("codex");
      if (action === "unsupported") {
        // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- Exercise the roster deadline, not rendering.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          completeConnectAi("chatgpt", null, setup, ProviderInstanceId.make("unsupported"));
          await vi.advanceTimersByTimeAsync(15_000);
        } finally {
          vi.useRealTimers();
        }
      } else {
        completeConnectAi("chatgpt", null, setup, instance);
        completeConnectAi("chatgpt", null, setup, instance);
      }
      stop();
      stop = registerWorkspaceAppAssistantMentions({
        environmentId,
        assistants: [],
        deliver,
        canvasProviders: new Set([instance]),
        editorRecipients: [{ handle: "editor-codex", name: "Local", editorProvider: instance }],
      });
      if (action !== "close")
        await vi.waitFor(() =>
          expect(received).toContainEqual({
            type: "result",
            id: 1,
            ok: action === "connect",
            ...(action === "connect" && { recipient: "editor-codex" }),
          }),
        );
      expect(deliver).toHaveBeenCalledTimes(action === "connect" ? 1 : 0);
    } finally {
      if (action !== "close") detach();
      closeConnectAi();
      stop();
      port.close();
      toggleMod(app.id, "agent-mentions", false);
      setEditor(null);
      closeEditor(app.id);
      await removeEditor(app);
    }
  },
);

it("refuses FigCraft providers without isolation", async () => {
  const app = editors.find((entry) => entry.id === "figcraft")!;
  await acquire(app, "get");
  const deliver = vi.fn(async () => true);
  const stop = registerWorkspaceAppAssistantMentions({
    environmentId: EnvironmentId.make("local"),
    editorsOnly: true,
    assistants: [],
    editorRecipients: [
      { name: "Local", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
    ],
    deliver,
  });
  let port!: MessagePort;
  const received: unknown[] = [];
  const guest = {
    postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
      port = ports[0]!;
      port.onmessage = ({ data }) => received.push(data);
    },
  } as unknown as Window;
  const detach = attachEditorBridge(
    guest,
    app.id,
    app.id,
    location.protocol + "//figcraft.artcraft.invalid/",
  )!;
  try {
    setEditor(app.id, true);
    toggleMod(app.id, "agent-mentions", true);
    await vi.waitFor(() =>
      expect(received.at(-1)).toEqual({
        type: "assistants",
        assistants: [{ name: "Agent", handle: "connect-agent" }],
      }),
    );
    const mention = { handle: "editor-pi", prompt: "What color?", source: "session:7:3:pin" };
    port.postMessage({ type: "mention", mention: { ...mention, deliveryId: "post" }, id: 1 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 1, ok: false }));
    expect(deliver).not.toHaveBeenCalled();
  } finally {
    detach();
    stop();
    port.close();
    toggleMod(app.id, "agent-mentions", false);
    setEditor(null);
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("does not replay an unconfirmed PhotoCraft edit or edit after a stop", async () => {
  const id = "photocraft";
  const frame = document.createElement("div");
  document.body.append(frame);
  const hide = registerAppCaptureTarget({
    key: "editor:photocraft",
    appId: id,
    appName: id,
    token: "mounted",
    kind: "editor-frame",
    getElement: () => frame,
  });
  let port!: MessagePort;
  let sent = 0;
  const guest = {
    postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
      port = ports[0]!;
      port.onmessage = ({ data }) => {
        if (data.type === "editSelection") sent++;
      };
    },
  } as unknown as Window;
  const detach = attachEditorBridge(
    guest,
    id,
    id,
    location.protocol + "//photocraft.artcraft.invalid/",
  )!;
  let unbind: (() => void) | undefined;
  try {
    setEditor(id, true);
    port.postMessage({
      type: "selection",
      documentId: "7",
      item: {
        id: "2",
        documentId: "7",
        title: "Violet",
        kind: "layer",
        metadata: { count: 1, editTarget: target },
      },
    });
    await vi.waitFor(() =>
      expect(currentAppSelection("editor:photocraft")?.metadata.editTarget).toBe(target),
    );
    unbind = bindSelectedItem("side-chat", currentAppSelection("editor:photocraft")!);
    const post = { app: id, target, busy: false, read: true, edited: false, current: () => true };
    let stopped = false;
    const current = () => (stopped ? undefined : post);
    const confirmEdit = { ...edit, confirm: true };
    const pin = { ...post, app: "figcraft" };
    const confirm = vi.mocked(requestConfirmDialog).mockClear();
    expect(await runCanvasPost(confirmEdit, () => pin, visible)).toMatchObject({
      applied: false,
      reason: "guest-stale-target",
    });
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockImplementationOnce(async () => {
      stopped = true;
      return true;
    });
    expect(await runCanvasPost(confirmEdit, current, visible)).toMatchObject({
      applied: false,
    });
    expect(sent).toBe(0);
    stopped = false;
    const attempt = runCanvasPost(edit, current, visible);
    await vi.waitFor(() => expect(sent).toBe(1));
    expect(await runCanvasPost(edit, current, visible)).toMatchObject({ applied: false });
    expect(await attempt).toMatchObject({ applied: false, reason: "post-timeout" });
    expect(await runCanvasPost(edit, current, visible)).toMatchObject({ applied: false });
    expect(sent).toBe(1);
  } finally {
    vi.mocked(requestConfirmDialog).mockReset();
    unbind?.();
    detach();
    port.close();
    hide();
    frame.remove();
    setEditor(null);
  }
});

it("blocks local agents in a PhotoCraft copy opened from FigCraft before PhotoCraft is installed", async () => {
  const fig = editors.find((entry) => entry.id === "figcraft")!;
  await acquire(fig, "get");
  const deliver = vi.fn(async () => true);
  const stop = registerWorkspaceAppAssistantMentions({
    environmentId: EnvironmentId.make("local"),
    editorsOnly: true,
    assistants: [],
    editorRecipients: [
      { name: "Local", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
    ],
    deliver,
  });
  let port!: MessagePort;
  const received: unknown[] = [];
  const guest = {
    postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
      port = ports[0]!;
      port.onmessage = ({ data }) => received.push(data);
    },
  } as unknown as Window;
  const id = "photo-copy-2";
  const detach = attachEditorBridge(
    guest,
    id,
    id,
    location.protocol + "//photocraft.artcraft.invalid/",
  )!;
  try {
    setEditor(id);
    await vi.waitFor(() =>
      expect(received).toContainEqual({
        type: "assistants",
        assistants: [],
      }),
    );
    port.postMessage({
      type: "selection",
      documentId: "7",
      item: { id: "2", documentId: "7", title: "Violet", kind: "layer", metadata: { count: 1 } },
    });
    const mention = {
      handle: "editor-pi",
      prompt: "Hi",
      source: "session:7:layer-2",
      deliveryId: "copy",
    };
    port.postMessage({ type: "mention", mention, id: 1 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 1, ok: false }));
    expect(deliver).not.toHaveBeenCalled();
  } finally {
    detach();
    stop();
    port.close();
    setEditor(null);
    closeEditor(fig.id);
    await removeEditor(fig);
  }
});

it.each(["openpencil", "openslide", "univer", "excalidraw", "opendesign", "presenton"])(
  "routes a %s comment to Claude and replies to that comment only",
  async (id) => {
    const deliver = vi.fn(
      async (
        _app: string,
        _key: string,
        message: Parameters<
          Parameters<typeof registerWorkspaceAppAssistantMentions>[0]["deliver"]
        >[2],
      ) => {
        message.response?.send("Increase the contrast.");
        return true;
      },
    );
    const stop = registerWorkspaceAppAssistantMentions({
      environmentId: EnvironmentId.make("local"),
      editorsOnly: true,
      assistants: [],
      editorRecipients: [
        {
          name: "Claude",
          handle: "editor-claude",
          editorProvider: ProviderInstanceId.make("claudeAgent"),
        },
      ],
      deliver,
    });
    let port!: MessagePort;
    const received: unknown[] = [];
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const guest = frame.contentWindow!;
    guest.postMessage = (_msg: unknown, _origin?: unknown, ports?: Transferable[]) => {
      if (!(ports?.[0] instanceof MessagePort)) return;
      port = ports[0];
      port.onmessage = ({ data }) => received.push(data);
    };
    const origin = location.protocol + "//" + id + ".artcraft.invalid/";
    expect(attachEditorBridge(guest, id, id, origin + "untrusted")).toBeUndefined();
    const detach = attachEditorBridge(guest, id, id, origin)!;
    const mention = {
      handle: "editor-claude",
      prompt: "Improve the heading",
      source: "board:7:comment-2",
      deliveryId: "comment-2",
    };
    try {
      setEditor(id);
      if (id === "excalidraw") {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: origin.slice(0, -1),
            source: guest,
            data: { channel: "excalidraw:ready" },
          }),
        );
        port.postMessage({ type: "mention", id: 0, mention });
        await vi.waitFor(() => expect(received).toEqual([{ type: "result", id: 0, ok: false }]));
        port.postMessage({ type: "commentsReady" });
        port.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" });
      }
      await vi.waitFor(() =>
        expect(received).toContainEqual({
          type: "assistants",
          assistants: [{ name: "Claude", handle: "editor-claude" }],
        }),
      );
      port.postMessage({ type: "mention", id: 1, mention });
      await vi.waitFor(() =>
        expect(received).toContainEqual({
          type: "reply",
          deliveryId: "comment-2",
          text: "Increase the contrast.",
        }),
      );
      if (id === "excalidraw") {
        // A live canvas announcement cannot upgrade a text-only comment install.
        expect(deliver.mock.calls[0]?.[2]).not.toHaveProperty("bindCanvas");
      }
      setEditor(null);
      port.postMessage({ type: "mention", id: 2, mention: { ...mention, deliveryId: "hidden" } });
      await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 2, ok: false }));
      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        id,
        "editor:" + id,
        expect.objectContaining({ editorProvider: "claudeAgent", prompt: mention.prompt }),
      );
    } finally {
      detach();
      stop();
      setEditor(null);
      frame.remove();
      port?.close();
    }
  },
);

it("scopes a PostHog mention to the selected insight and rejects mismatches", async () => {
  const deliver = vi.fn(async () => true);
  const stop = registerWorkspaceAppAssistantMentions({
    environmentId: EnvironmentId.make("local"),
    editorsOnly: true,
    assistants: [],
    editorRecipients: [
      { name: "Local", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
    ],
    deliver,
  });
  let port!: MessagePort;
  const received: unknown[] = [];
  const guest = {
    postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
      port = ports[0]!;
      port.onmessage = ({ data }) => received.push(data);
    },
  } as unknown as Window;
  const detach = attachEditorBridge(
    guest,
    "posthog",
    "PostHog",
    location.protocol + "//posthog.artcraft.invalid/",
  )!;
  const mention = (source: string, deliveryId: string) => ({
    handle: "editor-pi",
    prompt: "Why did signups drop?",
    source,
    deliveryId,
  });
  try {
    setEditor("posthog");
    await vi.waitFor(() =>
      expect(received).toContainEqual(expect.objectContaining({ type: "assistants" })),
    );
    port.postMessage({ type: "mention", mention: mention("session:7:insight-2", "a"), id: 1 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 1, ok: false }));
    port.postMessage({
      type: "selection",
      documentId: "7",
      item: {
        id: "2",
        documentId: "7",
        title: "Weekly signups",
        kind: "insight",
        metadata: { interval: "week", dateFrom: "-30d" },
      },
    });
    port.postMessage({ type: "mention", mention: mention("session:7:layer-2", "b"), id: 2 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 2, ok: false }));
    port.postMessage({ type: "mention", mention: mention("session:7:insight-2", "c"), id: 3 });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 3, ok: true }));
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      "posthog",
      "editor:posthog",
      expect.objectContaining({
        editorProvider: "pi",
        prompt: expect.stringMatching(
          /^Why did signups drop\?[\s\S]*PostHog · Weekly signups\ninterval: week/,
        ),
      }),
    );
  } finally {
    detach();
    stop();
    port.close();
    setEditor(null);
  }
});

it("reads a mentioned PostHog chart back only while it stays as shared, for its own chat", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const posthogChat = (name: string) => assistantDiscussionThreadPrefix("posthog") + name;
  // The same two steps _chat.tsx takes once the server names the chat a mention opened.
  const deliver = vi.fn(async (_app: string, key: string, mention: { deliveryId: string }) => {
    grantSelectedChartRead(key, posthogChat("a"), mention.deliveryId);
    return true;
  });
  const stop = registerWorkspaceAppAssistantMentions({
    environmentId: EnvironmentId.make("local"),
    editorsOnly: true,
    assistants: [],
    editorRecipients: [
      { name: "Local", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
    ],
    deliver,
  });
  const received: unknown[] = [];
  let port!: MessagePort;
  const guest = frame.contentWindow!;
  guest.postMessage = (_msg: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (ports?.[0] instanceof MessagePort) {
      port = ports[0];
      port.onmessage = ({ data }) => received.push(data);
    }
  };
  const clear = registerAppCaptureTarget({
    key: "editor:posthog",
    appId: "posthog",
    appName: "PostHog",
    token: "mounted",
    kind: "editor-frame",
    getElement: () => frame,
  });
  const url = location.protocol + "//posthog.artcraft.invalid/";
  let detach = attachEditorBridge(guest, "posthog", "PostHog", url)!;
  const select = (id: string | null, metadata: Record<string, string> = { interval: "week" }) =>
    port.postMessage({
      type: "selection",
      item:
        id === null
          ? null
          : { id, documentId: "7", title: "Chart " + id, kind: "insight", metadata },
    });
  const source = "posthog:7:insight-2";
  let ids = 0;
  const mention = async () => {
    const id = ++ids;
    port.postMessage({
      type: "mention",
      id,
      mention: { handle: "editor-pi", prompt: "Why?", source, deliveryId: "d" + id },
    });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id, ok: true }));
  };
  const shared = {
    selected: true,
    title: "Chart 2",
    kind: "insight",
    metadata: { interval: "week" },
  };
  const start = new Date("2026-12-15T12:00:00Z");
  vi.setSystemTime(start);
  try {
    setEditor("posthog");
    await vi.waitFor(() =>
      expect(received).toContainEqual(expect.objectContaining({ type: "assistants" })),
    );
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("2"));
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    await mention();
    expect(readSelectedChart(posthogChat("a"))).toEqual(shared);
    // The answer is exactly what the tool contract accepts, and the request is the one it sends.
    expect(decodeChartRead(readSelectedChart(posthogChat("a")))).toEqual(shared);
    expect(decodeChartRequest({ operation: "readSelection", app: "posthog" })).toBeDefined();
    // Another chat reads nothing, and a delivery id is good for one grant only.
    expect(readSelectedChart(posthogChat("b"))).toEqual({ selected: false });
    grantSelectedChartRead("editor:posthog", posthogChat("b"), "d1");
    expect(readSelectedChart(posthogChat("b"))).toEqual({ selected: false });

    // A hidden app is no longer the active PostHog app.
    const rects = vi.spyOn(frame, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });
    rects.mockRestore();
    expect(readSelectedChart(posthogChat("a"))).toEqual(shared);

    // Details the mention never shared end the grant, even for the same chart.
    select("2", { interval: "week", dateFrom: "-90d" });
    await vi.waitFor(() =>
      expect(currentAppSelection("editor:posthog")?.metadata.dateFrom).toBe("-90d"),
    );
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });
    select("2");
    await vi.waitFor(() =>
      expect(currentAppSelection("editor:posthog")?.metadata.dateFrom).toBeUndefined(),
    );
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    // Deselecting, which the guest does on close, navigation, unmount and page hide, ends it for good.
    await mention();
    expect(readSelectedChart(posthogChat("a"))).toEqual(shared);
    select(null);
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")).toBeNull());
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("2"));
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    // So does moving to another chart and back.
    await mention();
    select("3");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("3"));
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("2"));
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    // The grant lapses after five minutes.
    await mention();
    expect(readSelectedChart(posthogChat("a"))).toEqual(shared);
    vi.setSystemTime(new Date(start.getTime() + 300_001));
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });
    vi.setSystemTime(start);
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    // A reload or sign-out loads a new guest document: the old frame's grant ends with its bridge,
    // and the same chart in the new document stays unreadable until it is mentioned again.
    await mention();
    expect(readSelectedChart(posthogChat("a"))).toEqual(shared);
    detach();
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });
    detach = attachEditorBridge(guest, "posthog", "PostHog", url)!;
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("2"));
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    // The user can close and reopen the same chart before the server returns the chat id.
    deliver.mockImplementationOnce(async (_app, key, message) => {
      select(null);
      await vi.waitFor(() => expect(currentAppSelection(key)).toBeNull());
      select("2");
      await vi.waitFor(() => expect(currentAppSelection(key)?.id).toBe("2"));
      grantSelectedChartRead(key, posthogChat("a"), message.deliveryId);
      return true;
    });
    await mention();
    expect(readSelectedChart(posthogChat("a"))).toEqual({ selected: false });

    // A chat id the server did not derive for PostHog gets no grant.
    port.postMessage({
      type: "mention",
      id: 99,
      mention: { handle: "editor-pi", prompt: "Why?", source, deliveryId: "dx" },
    });
    deliver.mockImplementationOnce(async (_app, key, mention) => {
      grantSelectedChartRead(key, "assistant-discussion-" + "f".repeat(64), mention.deliveryId);
      return true;
    });
    await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 99, ok: true }));
    expect(readSelectedChart("assistant-discussion-" + "f".repeat(64))).toEqual({
      selected: false,
    });
  } finally {
    vi.useRealTimers();
    detach();
    clear();
    stop();
    frame.remove();
    port.close();
    setEditor(null);
  }
});

it.each([
  ["figcraft", "figcraft", true, true, 1],
  ["a click that is no longer fresh", "figcraft", false, true, 0],
  ["another editor", "photocraft", true, true, 0],
  ["a desktop without the bridge", "figcraft", true, false, 0],
] as const)(
  "pastes natively for the guest's click: %s",
  async (_name, id, active, bridge, calls) => {
    const pasteAsText = vi.fn(async () => {});
    vi.stubGlobal("desktopBridge", bridge ? { pasteAsText } : undefined);
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive: active },
    });
    let port!: MessagePort;
    const guest = {
      postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
        port = ports[0]!;
      },
    } as unknown as Window;
    const origin = location.protocol + "//" + id + ".artcraft.invalid/";
    const detach = attachEditorBridge(guest, id, id, origin)!;
    try {
      setEditor(id, true);
      port.postMessage({ type: "paste" });
      // Port messages arrive in order: once the selection after it is seen, the paste was handled.
      port.postMessage({
        type: "selection",
        item: { id: "2", documentId: "a", kind: "layer", title: "Cover", metadata: { count: 1 } },
      });
      await vi.waitFor(() => expect(currentAppSelection("editor:" + id)).not.toBeNull());
      expect(pasteAsText).toHaveBeenCalledTimes(calls);
    } finally {
      detach();
      port.close();
      setEditor(null);
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, "userActivation");
    }
  },
);

it.each(["excalidraw", "figcraft", "photocraft", "photo-copy-1"])(
  "creates once in the bound %s frame without a selection",
  async (id) => {
    const app = id.startsWith("photo-copy-") ? "photocraft" : id;
    const origin =
      app === "excalidraw"
        ? "https://excalidraw.com"
        : location.protocol + "//" + app + ".artcraft.invalid";
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const guest = frame.contentWindow!;
    const sent: unknown[] = [];
    let port: MessagePort | undefined;
    guest.postMessage = (_msg: unknown, _origin?: unknown, ports?: Transferable[]) => {
      if (!(ports?.[0] instanceof MessagePort)) return;
      port = ports[0];
      port.onmessage = ({ data }) => {
        if (data.type === "figcraftMods" || (data.type === "assistants" && app !== "excalidraw"))
          return;
        if (data.type === "readElements") {
          port?.postMessage(
            {
              type: "editResult",
              id: data.id,
              ok: true,
              data: { available: true, elements: [{ id }] },
            },
            [],
          );
          return;
        }
        sent.push(data);
        port?.postMessage({ type: "editResult", id: data.id, ok: true }, []);
      };
    };
    const clear = registerAppCaptureTarget({
      key: "editor:" + id,
      appId: id,
      appName: app,
      token: "mounted",
      kind: "editor-frame",
      getElement: () => frame,
    });
    const detach = attachEditorBridge(guest, id, app, origin + "/")!;
    const prompt =
      app === "figcraft"
        ? "Add three editable phone screens to this canvas: Home, Search, and Profile."
        : "Draw an orange circle";
    const prepare = () =>
      appViewContextForSend(prompt, null, "test", new Set(), {
        editor: editorForSend("thread", "local"),
      });
    const payload = () => {
      const context = prepare();
      context?.markDelivered();
      return context?.record.payload as { createTarget?: string } | undefined;
    };
    const arrow = {
      type: "arrow",
      x: 130,
      y: 70,
      width: 100,
      height: 0,
      color: "#201B90",
    } as const;
    const frames = ["Home", "Search", "Profile"].flatMap((name, index) => [
      {
        type: "frame" as const,
        name,
        x: index * 420,
        y: 0,
        width: 390,
        height: 844,
        color: "#ffffff",
      },
      { type: "text" as const, text: name, x: 16, y: 16, width: 200, height: 40, color: "#222222" },
    ]);
    const circle = {
      type: "ellipse",
      x: 10,
      y: 10,
      width: 120,
      height: 120,
      color: "#ff8800",
    } as const;
    const elements = [
      ...(app === "figcraft" ? frames : []),
      ...(app === "excalidraw" ? [arrow] : []),
      circle,
    ] as const;
    const apply = (token: unknown, confirm = false, thread = "thread", environment = "local") =>
      createVisibleContent(
        { operation: "createContent", target: String(token), confirm, elements },
        thread,
        environment,
        visible,
      );
    try {
      setEditor(id, true);
      expect(payload()).not.toHaveProperty("createTarget");
      if (app === "excalidraw") {
        const ready = (from: string) =>
          window.dispatchEvent(
            new MessageEvent("message", {
              origin: from,
              source: guest,
              data: { channel: "excalidraw:ready" },
            }),
          );
        ready("https://excalidraw.com.invalid");
        expect(port).toBeUndefined();
        ready(origin);
      }
      port!.postMessage({ type: "canvas", target }, []);
      await vi.waitFor(() => expect(payload()).toHaveProperty("createTarget"));
      if (app !== "excalidraw") {
        expect(await readVisibleScene(visible)).toEqual({ available: true, elements: [{ id }] });
        expect(
          await setVisibleBackground(
            { operation: "setBackground", color: "#ffffff", confirm: false },
            visible,
          ),
        ).toEqual({ applied: false, reason: "input-refused" });
      }
      const initial = payload();
      expect(initial).toMatchObject({
        note: expect.stringContaining("agent_native_create_content"),
        selection: "",
      });
      // The model sees the union in the tool schema. The turn must narrow it to this board.
      const types =
        app === "excalidraw"
          ? "rectangle, ellipse, text, diamond, triangle, arrow"
          : app === "figcraft"
            ? "rectangle, ellipse, text, frame"
            : "rectangle, ellipse, text";
      expect(initial).toMatchObject({ note: expect.stringContaining(`Use only ${types}.`) });
      const token = initial?.createTarget;
      // Even a malformed type that bypasses the wire schema must fail before approval.
      vi.mocked(requestConfirmDialog).mockClear();
      const unsupported =
        app === "excalidraw" ? ["hexagon" as "rectangle"] : (["diamond", "triangle"] as const);
      for (const type of unsupported) {
        expect(
          await createVisibleContentResult(
            {
              operation: "createContent",
              target: String(token),
              confirm: true,
              elements: [circle, { ...circle, type }],
            },
            "thread",
            "local",
            visible,
          ),
        ).toEqual({ applied: false, reason: "input-refused" });
      }
      expect(requestConfirmDialog).not.toHaveBeenCalled();
      expect(sent).toEqual([]);
      if (app === "excalidraw") {
        expect(initial).toMatchObject({ note: expect.stringContaining("run each arrow") });
      } else {
        expect(
          await createVisibleContent(
            {
              operation: "createContent",
              target: String(token),
              confirm: false,
              elements: [...elements, arrow],
            },
            "thread",
            "local",
            visible,
          ),
        ).toBe(false);
        expect(sent).toEqual([]);
      }
      if (app === "figcraft") {
        expect(initial).toMatchObject({ note: expect.stringContaining("frame") });
      } else {
        expect(
          await createVisibleContent(
            { operation: "createContent", target: String(token), confirm: false, elements: frames },
            "thread",
            "local",
            visible,
          ),
        ).toBe(false);
        expect(sent).toEqual([]);
      }
      expect(token).not.toBe(target);
      expect(await apply(token, false, "other")).toBe(false);
      expect(await apply(token, false, "thread", "remote")).toBe(false);
      expect(await apply(target)).toBe(false);
      vi.mocked(requestConfirmDialog).mockClear().mockResolvedValueOnce(false);
      expect(await Promise.all([apply(token, true), apply(token, true)])).toEqual([false, false]);
      expect(requestConfirmDialog).toHaveBeenCalledTimes(1);
      expect(await apply(token)).toBe(false);
      if (app === "excalidraw") {
        const rectangle = { ...circle, type: "rectangle", width: 200 } as const;
        const label = { ...circle, type: "text", text: "Start" } as const;
        for (const [objects, summary] of [
          [[circle], "Circle × 1"],
          [
            [circle, rectangle, { ...circle, x: 240 }, arrow, { ...circle, width: 90 }],
            "Circle × 2 · Rectangle × 1 · Arrow × 1 · Ellipse × 1",
          ],
          [[circle, label, arrow, { ...label, text: "Finish" }], "Start · Finish"],
          [
            [
              rectangle,
              { ...circle, x: 240 },
              { ...circle, type: "triangle" },
              { ...circle, type: "diamond" },
            ],
            "Rectangle × 1 · Circle × 1 · Triangle × 1 · Diamond × 1",
          ],
        ] as const) {
          const target = String(payload()?.createTarget);
          const confirm = vi.mocked(requestConfirmDialog).mockClear().mockResolvedValueOnce(false);
          expect(
            await createVisibleContent(
              { operation: "createContent", target, confirm: true, elements: objects },
              "thread",
              "local",
              visible,
            ),
          ).toBe(false);
          expect(confirm).toHaveBeenCalledExactlyOnceWith(
            `Add editable objects to this Excalidraw board?\n${summary}`,
          );
          expect(await apply(target)).toBe(false);
          expect(sent).toEqual([]);
        }
      }
      const stale = payload()?.createTarget;
      vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
        port!.postMessage({ type: "canvas", target: null }, []);
        await vi.waitFor(() => expect(payload()).not.toHaveProperty("createTarget"));
        return true;
      });
      expect(await apply(stale, true)).toBe(false);
      port!.postMessage({ type: "canvas", target }, []);
      await vi.waitFor(() => expect(payload()).toHaveProperty("createTarget"));
      const switched = payload()?.createTarget;
      setEditor("other", true);
      expect(await apply(switched)).toBe(false);
      setEditor(id, true, { source: "/tmp/workspace" });
      expect(payload()).not.toHaveProperty("createTarget");
      setEditor(id, true);
      expect(sent).toEqual([]);
      // A failed launch that deleted its bootstrap thread gets a new ID. Keep
      // the target only for that restored draft on the same unchanged canvas.
      const draft = editorForSend("thread", "local");
      const restore = draft?.restoreCreateTarget;
      if (!restore) throw new Error("Missing editor");
      const failed = appViewContextForSend(prompt, null, "test", new Set(), { editor: draft })!;
      const undoDelivery = failed.markDelivered();
      undoDelivery();
      const restored = (failed.record.payload as { createTarget: string }).createTarget;
      restore("replacement", [failed.record]);
      expect(await apply(restored)).toBe(false);
      expect(await apply(restored, true, "replacement", "remote")).toBe(false);
      vi.mocked(requestConfirmDialog).mockClear().mockResolvedValueOnce(true);
      expect(await apply(restored, true, "replacement")).toBe(true);
      expect(requestConfirmDialog).toHaveBeenCalledTimes(1);
      expect(await apply(restored, false, "replacement")).toBe(false);
      expect(sent.splice(0)).toEqual([
        expect.objectContaining({ type: "createContent", target, elements }),
      ]);
      const placement = { anchor: "arrow", side: "below" } as const;
      const relative = String(payload()?.createTarget);
      const anchored = () =>
        createVisibleContent(
          {
            operation: "createContent",
            target: relative,
            confirm: true,
            elements: [circle],
            placement,
          },
          "thread",
          "local",
          visible,
        );
      vi.mocked(requestConfirmDialog).mockClear();
      if (app === "excalidraw") vi.mocked(requestConfirmDialog).mockResolvedValueOnce(true);
      expect(await anchored()).toBe(app === "excalidraw");
      expect(await anchored()).toBe(false);
      expect(requestConfirmDialog).toHaveBeenCalledTimes(app === "excalidraw" ? 1 : 0);
      if (app === "excalidraw") {
        expect(initial).toMatchObject({ note: expect.stringContaining(JSON.stringify(placement)) });
        expect(sent.splice(0)).toEqual([
          expect.objectContaining({ target, elements: [circle], placement }),
        ]);
      } else expect(sent).toEqual([]);
      const newer = payload()?.createTarget;
      restore("replacement", [failed.record]);
      expect(await apply(newer, false, "replacement")).toBe(false);
      // Never transfer an approval already in progress, even if it later succeeds.
      const pending = prepare()!;
      pending.markDelivered();
      const approving = (pending.record.payload as { createTarget: string }).createTarget;
      vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
        restore("replacement", [pending.record]);
        return true;
      });
      expect(await apply(approving, true)).toBe(false);
      expect(await apply(approving, false, "replacement")).toBe(false);
      const earlier = editorForSend("thread", "local");
      const delayed = prepare()!;
      const original = prepare()!;
      original.markDelivered();
      delayed.markDelivered();
      expect(await apply((delayed.record.payload as { createTarget: string }).createTarget)).toBe(
        false,
      );
      const fresh = (original.record.payload as { createTarget: string }).createTarget;
      // A second message can fail attachment validation before it ever leaves the composer.
      const abandoned = prepare()!;
      const unused = (abandoned.record.payload as { createTarget: string }).createTarget;
      expect(unused).toBeTruthy();
      expect(unused).not.toBe(fresh);
      expect(await apply(unused)).toBe(false);
      // A failed send restores both the inline reference and its original record.
      const retry = appViewContextForSend(
        prompt + "\n\n" + original.reference,
        null,
        "test",
        new Set([original.record.contextId]),
        { editor: editorForSend("thread", "local") },
      );
      expect(retry).toBeNull();
      // A delayed or abandoned send cannot replace a newer target either.
      expect(
        appViewContextForSend("Older send", null, "test", new Set(), { editor: earlier })?.record
          .payload,
      ).not.toHaveProperty("createTarget");
      // A scene read occupies the port without changing the canvas. Retry the same
      // delivered target after the read, including a read that starts during approval.
      const draw = (confirm: boolean) =>
        createVisibleContentResult(
          { operation: "createContent", target: fresh, confirm, elements },
          "thread",
          "local",
          visible,
        );
      const reading = readVisibleScene(visible);
      expect(await draw(false)).toEqual({ applied: false, reason: "post-busy" });
      expect(await reading).toMatchObject({ available: true });
      let duringApproval: ReturnType<typeof readVisibleScene> | undefined;
      vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
        duringApproval = readVisibleScene(visible);
        return true;
      });
      expect(await draw(true)).toEqual({ applied: false, reason: "post-busy" });
      expect(await duringApproval).toMatchObject({ available: true });
      expect(sent).toEqual([]);
      vi.mocked(requestConfirmDialog).mockClear().mockResolvedValueOnce(true);
      expect(await Promise.all([apply(fresh, true), apply(fresh, true), apply(fresh)])).toEqual([
        true,
        false,
        false,
      ]);
      expect(requestConfirmDialog).toHaveBeenCalledTimes(1);
      if (app === "figcraft")
        expect(requestConfirmDialog).toHaveBeenCalledWith(
          expect.stringContaining("Home · Search · Profile"),
        );
      expect(await apply(fresh)).toBe(false);
      expect(sent).toEqual([expect.objectContaining({ type: "createContent", target, elements })]);
      if (app === "figcraft") {
        // FigCraft publishes the resulting canvas after the successful edit result.
        // Use the next selection message on the same port as a delivery barrier.
        const publishCanvas = async (revision: string, sameSnapshot = false) => {
          port!.postMessage(
            {
              type: "canvas",
              target: target.slice(0, -1) + revision,
              sameSnapshot,
            },
            [],
          );
          port!.postMessage(
            {
              type: "selection",
              item: { id: revision, documentId: "1", title: "Home", kind: "layer", metadata: {} },
            },
            [],
          );
          await vi.waitFor(() => expect(currentAppSelection("editor:figcraft")?.id).toBe(revision));
        };
        await publishCanvas("3");
        const beforeHide = payload()?.createTarget;
        port!.postMessage({ type: "canvas", target: null, sameSnapshot: true }, []);
        await publishCanvas("4", true);
        expect(await apply(beforeHide)).toBe(false);
        const correction = payload()?.createTarget;
        vi.mocked(requestConfirmDialog).mockClear().mockResolvedValue(true);
        expect(await apply(correction, true)).toBe(false);
        expect(requestConfirmDialog).not.toHaveBeenCalled();
        expect(await apply(correction)).toBe(false);
        expect(sent).toHaveLength(1);
        // The rejected replay leaves this send available for the missing frames.
        const missing = [
          { ...frames[0]!, type: "frame", name: "Saved" },
          { ...frames[1]!, type: "text", text: "Saved" },
        ] as const;
        const changed = [frames[0]!, { ...frames[1]!, type: "text", text: "Welcome" }] as const;
        const addMissing = (token: unknown, mixed = false) =>
          createVisibleContent(
            {
              operation: "createContent",
              target: String(token),
              confirm: true,
              elements: structuredClone(
                mixed ? [...changed, ...frames.slice(2, 4), ...missing] : missing,
              ),
            },
            "thread",
            "local",
            visible,
          );
        // Only Search is unchanged. Keep the edited Home and the new Saved, in order.
        expect(await addMissing(correction, true)).toBe(true);
        expect(requestConfirmDialog).toHaveBeenCalledWith(expect.stringMatching(/Home · Saved$/));
        expect(sent.at(-1)).toMatchObject({ elements: [...changed, ...missing] });
        await publishCanvas("5");
        expect(await addMissing(payload()?.createTarget)).toBe(false);
        await publishCanvas("6"); // Undo.
        expect(await addMissing(correction)).toBe(false);
        expect(await addMissing(payload()?.createTarget)).toBe(true);
        expect(sent).toHaveLength(3);
        const imageRef = "11234567-abcd-4000-8012-123456789012";
        const selectImage = async (id: string) => {
          port!.postMessage(
            {
              type: "selection",
              item: {
                id,
                documentId: "1",
                title: "Photo",
                kind: "rectangle",
                metadata: { count: 2, imageRefs: id + "=" + imageRef },
              },
            },
            [],
          );
          await vi.waitFor(() => expect(currentAppSelection("editor:figcraft")?.id).toBe(id));
        };
        await selectImage("10");
        const imageBatch = (target: string) =>
          createVisibleContent(
            {
              operation: "createContent",
              target,
              confirm: true,
              elements: [frames[0]!, { ...circle, imageRef }],
            },
            "thread",
            "local",
            visible,
          );
        vi.mocked(requestConfirmDialog).mockClear();
        expect(await imageBatch(String(payload()?.createTarget))).toBe(false);
        expect(requestConfirmDialog).not.toHaveBeenCalled();
        const attached = () => {
          const selected = appViewContextForSend(prompt, null, "test", new Set(), {
            editor: editorForSend("thread", "local"),
            selectedItem: currentAppSelection("editor:figcraft"),
          })!;
          expect(selected.record.payload).toMatchObject({
            note: expect.stringContaining("imageRef"),
            selection: expect.stringContaining(imageRef),
          });
          selected.markDelivered();
          return (selected.record.payload as { createTarget: string }).createTarget;
        };
        const stale = attached();
        vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
          await selectImage("11");
          return true;
        });
        expect(await imageBatch(stale)).toBe(false);
        expect(requestConfirmDialog).toHaveBeenCalledTimes(1);
        expect(sent).toHaveLength(3);
        expect(await imageBatch(attached())).toBe(true);
        expect(sent.at(-1)).toMatchObject({ elements: [frames[0], { ...circle, imageRef }] });
      }
      if (app === "excalidraw") {
        // A code window needs the v10 capability the guest advertises; without it no dialog opens.
        const windowObject = {
          ...circle,
          type: "codeWindow",
          codeWindow: { language: "json", code: "{}" },
        } as const;
        const request = (target: string) => ({
          operation: "createContent" as const,
          target,
          confirm: true,
          elements: [windowObject, { ...windowObject, x: 500 }],
        });
        const missing = vi.mocked(requestConfirmDialog).mockClear();
        expect(
          await createVisibleContentResult(
            request(String(payload()?.createTarget)),
            "thread",
            "local",
            visible,
          ),
        ).toEqual({ applied: false, reason: "input-refused" });
        expect(missing).not.toHaveBeenCalled();
        port!.postMessage({ type: "canvas", target, codeWindow: true }, []);
        const supported = vi.mocked(requestConfirmDialog).mockClear();
        await vi.waitFor(async () => {
          const live = payload();
          expect(live).toMatchObject({
            note: expect.stringContaining(`Use only ${types}, codeWindow.`),
          });
          supported.mockResolvedValueOnce(false);
          await createVisibleContent(
            request(String(live?.createTarget)),
            "thread",
            "local",
            visible,
          );
          expect(supported).toHaveBeenCalledWith(
            "Add editable objects to this Excalidraw board?\nCode window × 2",
          );
        });
        port!.postMessage({ type: "canvas", target }, []);
        await vi.waitFor(() => expect(payload()).toHaveProperty("createTarget"));
      }
    } finally {
      vi.mocked(requestConfirmDialog).mockReset();
      detach();
      clear();
      frame.remove();
      port?.close();
      setEditor(null);
    }
  },
);

it("names each create refusal with one bounded reason for the local trace", async () => {
  const origin = "https://excalidraw.com";
  const key = "editor:excalidraw";
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const guest = frame.contentWindow!;
  const sent: string[] = [];
  const held: string[] = [];
  const updates: unknown[] = [];
  let updateReply: Record<string, unknown> = { ok: true };
  let hold = false;
  let reply: Record<string, unknown> = { ok: true };
  let port!: MessagePort;
  guest.postMessage = (_message: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (!(ports?.[0] instanceof MessagePort)) return;
    port = ports[0];
    port.onmessage = ({ data }) => {
      if (data.type === "updateElements") {
        updates.push(data.target);
        port.postMessage({ type: "editResult", id: data.id, ...updateReply }, []);
        return;
      }
      if (data.type !== "createContent") return;
      sent.push(data.id);
      if (hold) held.push(data.id);
      else port.postMessage({ type: "editResult", id: data.id, ...reply }, []);
    };
  };
  const capture = (token: string) =>
    registerAppCaptureTarget({
      key,
      appId: "excalidraw",
      appName: "excalidraw",
      token,
      kind: "editor-frame",
      getElement: () => frame,
    });
  let clear = capture("mounted");
  const detach = attachEditorBridge(guest, "excalidraw", "Excalidraw", origin + "/")!;
  const circle = { type: "ellipse", x: 10, y: 10, width: 120, height: 120, color: "#ff8800" };
  // Messages on one port arrive in order, so a selection after a canvas proves the canvas landed.
  let revision = 0;
  const publish = async (canvas: string | null, fingerprint?: string) => {
    const id = String(++revision);
    port.postMessage({ type: "canvas", target: canvas, fingerprint }, []);
    port.postMessage({
      type: "selection",
      item: { id, documentId: "board", kind: "rectangle", title: "Box", metadata: {} },
    });
    await vi.waitFor(() => expect(currentAppSelection(key)?.id).toBe(id));
  };
  const token = () => {
    const context = appViewContextForSend("Draw an orange circle", null, "test", new Set(), {
      editor: editorForSend("thread", "local"),
    });
    if (!context) throw new Error("No app view context");
    context.markDelivered();
    return String((context.record.payload as { createTarget?: string }).createTarget);
  };
  const create = (
    target: string,
    confirm = false,
    shown = visible,
    elements: ReadonlyArray<object> = [circle],
  ) =>
    createVisibleContentResult(
      { operation: "createContent", target, confirm, elements } as Parameters<
        typeof createVisibleContentResult
      >[0],
      "thread",
      "local",
      shown,
    );
  try {
    setEditor("excalidraw", true);
    window.dispatchEvent(
      new MessageEvent("message", { origin, source: guest, data: { channel: "excalidraw:ready" } }),
    );
    await publish(target, "2:ab");
    const scene = editorScene();
    expect(scene).toBeDefined();
    await publish(null);
    await publish("12345678-abcd-4000-8012-123456789013", "2:ab");
    expect(editorScene()).toBe(scene);
    await publish(target, "3:cd");
    expect(editorScene()).not.toBe(scene);
    expect(await create(token())).toEqual({ applied: true });
    // Each refusal carries one category and nothing else: no content, no element IDs.
    const outcomes: Record<string, unknown>[] = [];
    const record = async (outcome: Promise<Record<string, unknown>>) => {
      const result = await outcome;
      expect(Object.keys(result).toSorted()).toEqual(
        result.applied ? ["applied"] : ["applied", "reason"],
      );
      outcomes.push(result);
    };
    const used = token();
    await create(used);
    await record(create(used));
    await record(create(token(), false, () => false));
    await record(create(token(), false, visible, [{ ...circle, type: "frame", name: "Home" }]));
    const mocked = vi.mocked(requestConfirmDialog);
    mocked.mockReset().mockResolvedValueOnce(false);
    await record(create(token(), true));
    let approve!: (approved: boolean) => void;
    mocked.mockImplementationOnce(() => new Promise((resolve) => (approve = resolve)));
    const asking = token();
    const first = create(asking, true);
    await record(create(asking, true));
    approve(true);
    await first;
    mocked.mockImplementationOnce(async () => {
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
      return true;
    });
    await record(create(token(), true).finally(() => vi.mocked(Date.now).mockRestore()));
    mocked.mockImplementationOnce(async () => {
      clear();
      clear = capture("remounted");
      return true;
    });
    await record(create(token(), true));
    hold = true;
    const inFlight = create(token());
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await record(create(token()));
    port.postMessage({ type: "editResult", id: held.shift(), ok: true }, []);
    expect(await inFlight).toEqual({ applied: true });
    hold = false;
    // Guest categories pass through; anything unlisted, such as an element ID, becomes "unknown".
    for (const reason of ["guest-no-aim-modal", "guest-stale-target", "#element-7", 7]) {
      reply = { ok: false, reason };
      await record(create(token()));
    }
    // A refusal sent by the guest came after dispatch and cannot renew the target.
    reply = { ok: false, reason: "post-busy" };
    const dispatched = token();
    expect(await create(dispatched)).toEqual({ applied: false, reason: "post-busy" });
    expect(await create(dispatched)).toEqual({ applied: false, reason: "grant-revoked" });
    // A guest that predates reasons still refuses, with nothing to name.
    reply = { ok: false };
    expect(await create(token())).toEqual({ applied: false });
    expect(outcomes).toEqual(
      [
        "grant-revoked",
        "frame-hidden",
        "input-refused",
        "dialog-declined",
        "dialog-busy",
        "grant-expired",
        "capture-changed",
        "post-busy",
        "guest-no-aim-modal",
        "guest-stale-target",
        "unknown",
        "unknown",
      ].map((reason) => ({ applied: false, reason })),
    );
    // Auto edits the open board without a dialog; the confirm flag the server sets below Auto
    // still asks, and a decline changes nothing.
    const updateResult = (confirm: boolean, shown = visible) =>
      updateVisibleScene(
        { operation: "updateElements", confirm, elements: [{ id: "a", text: "Hi" }] } as Parameters<
          typeof updateVisibleScene
        >[0],
        shown,
      );
    const update = async (confirm: boolean, shown = visible) =>
      (await updateResult(confirm, shown)).applied;
    mocked.mockReset();
    updates.length = 0;
    expect(await update(false)).toBe(true);
    expect(mocked).not.toHaveBeenCalled();
    expect(updates).toEqual([target]);
    expect(await update(false, () => false)).toBe(false);
    expect(updates).toHaveLength(1);
    mocked.mockResolvedValueOnce(false);
    expect(await updateResult(true)).toEqual({ applied: false, reason: "dialog-declined" });
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    mocked.mockResolvedValueOnce(true);
    expect(await update(true)).toBe(true);
    expect(updates).toHaveLength(2);
    mocked.mockResolvedValueOnce(false);
    expect(
      await setVisibleBackground(
        { operation: "setBackground", color: "#ffffff", confirm: true },
        visible,
      ),
    ).toEqual({ applied: false, reason: "dialog-declined" });
    expect(updates).toHaveLength(2);
    // The guest's refusal reason reaches the server, which tells the model to wait for the person.
    updateReply = { ok: false, reason: "guest-label-editing" };
    expect(await updateResult(false)).toEqual({ applied: false, reason: "guest-label-editing" });
    updateReply = { ok: false, reason: "<script>" };
    expect(await updateResult(false)).toEqual({ applied: false, reason: "unknown" });
    updateReply = { ok: true };
  } finally {
    vi.mocked(requestConfirmDialog).mockReset();
    detach();
    clear();
    frame.remove();
    port?.close();
    setEditor(null);
  }
});

// The chat sent its prompt, then a mod install reloaded the board mid-turn. The model's first
// create must land on the reloaded board exactly once, without replaying anything. The carried
// create target moves only to the same slot, origin, environment and thread inside the reload window.
describe("a create target across a mid-turn reload", () => {
  const origin = "https://excalidraw.com";
  const key = "editor:excalidraw";
  const other = "22345678-abcd-4000-8012-123456789012";
  const sent: unknown[] = [];
  // The saved drawing outlives a reload, like the real board.
  let board: object[] = [];
  let boards = 0;
  const mounts: { stop: () => void; port?: MessagePort | undefined }[] = [];
  const mount = (guestOrigin = origin) => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const guest = frame.contentWindow!;
    const mounted: {
      port?: MessagePort | undefined;
      stop: () => void;
      frame: HTMLIFrameElement;
      hide: () => void;
      show: () => void;
      refuse?: string;
    } = { stop: () => {}, hide: () => {}, show: () => {}, frame };
    guest.postMessage = (_message: unknown, _origin?: unknown, ports?: Transferable[]) => {
      if (!(ports?.[0] instanceof MessagePort)) return;
      const port = ports[0];
      mounted.port = port;
      port.onmessage = ({ data }) => {
        if (data.type === "readElements" && mounted.refuse) {
          port.postMessage(
            { type: "editResult", id: data.id, ok: false, reason: mounted.refuse },
            [],
          );
          return;
        }
        if (data.type === "readElements") {
          port.postMessage(
            {
              type: "editResult",
              id: data.id,
              ok: true,
              data: { available: true, elements: board },
            },
            [],
          );
          return;
        }
        if (data.type !== "createContent") return;
        sent.push(data);
        board = [...board, ...data.elements];
        port.postMessage({ type: "editResult", id: data.id, ok: true }, []);
        // A changed scene announces a new board, as the real guest does.
        port.postMessage(
          {
            type: "canvas",
            target: `32345678-abcd-4000-8012-${String(++boards).padStart(12, "0")}`,
          },
          [],
        );
      };
    };
    const register = () =>
      registerAppCaptureTarget({
        key,
        appId: "excalidraw",
        appName: "excalidraw",
        token: "mounted",
        kind: "editor-frame",
        getElement: () => frame,
      });
    let clear = register();
    mounted.hide = () => clear();
    mounted.show = () => {
      clear = register();
    };
    const detach = attachEditorBridge(guest, "excalidraw", "Excalidraw", guestOrigin + "/")!;
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: guestOrigin,
        source: guest,
        data: { channel: "excalidraw:ready" },
      }),
    );
    mounted.stop = () => (detach(), clear(), frame.remove());
    mounts.push(mounted);
    return mounted;
  };
  const create = (token: string, thread = "thread") =>
    createVisibleContentResult(
      {
        operation: "createContent",
        target: token,
        confirm: false,
        elements: [{ type: "ellipse", x: 0, y: 0, width: 80, height: 80, color: "#ff8800" }],
      },
      thread,
      "local",
      visible,
    );
  // A guest message is handled in order: once the marker lands, the canvas before it has too.
  const settle = async (mounted: { port?: MessagePort | undefined }, id: string) => {
    mounted.port!.postMessage(
      {
        type: "selection",
        item: { id, documentId: "board", kind: "rectangle", title: "Box", metadata: {} },
      },
      [],
    );
    await vi.waitFor(() => expect(currentAppSelection(key)?.id).toBe(id));
  };
  const prepare = async (thread: string) => {
    const context = await vi.waitFor(() => {
      const prepared = appViewContextForSend("Draw an HTTP diagram", null, "test", new Set(), {
        editor: editorForSend(thread, "local"),
      });
      expect(prepared?.record.payload).toHaveProperty("createTarget");
      return prepared!;
    });
    context.markDelivered();
    return (context.record.payload as { createTarget: string }).createTarget;
  };
  const arrow = { type: "arrow", x: 10, y: 10, width: 120, height: 0, color: "#000000" };
  const codeWindow = { type: "codeWindow", language: "ts", title: "app.ts", code: "fetchUser()" };
  const sendPrompt = async () => {
    sent.length = 0;
    board = [arrow, codeWindow];
    const first = mount();
    setEditor("excalidraw", true);
    first.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
    return { first, token: await prepare("thread") };
  };
  const cleanup = () => {
    vi.useRealTimers();
    for (const mounted of mounts.splice(0)) {
      mounted.stop();
      mounted.port?.close();
    }
    setEditor(null);
  };
  const scenario = (name: string, run: () => Promise<void>) =>
    it(name, async () => {
      try {
        await run();
      } finally {
        cleanup();
      }
    });

  scenario("applies the first create once on the reloaded board and refuses a reuse", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await vi.waitFor(async () => expect(await create(token)).toEqual({ applied: true }));
    expect(sent).toHaveLength(1);
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    // A later reload cannot bring the spent target back.
    second.stop();
    const third = mount();
    third.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
    third.port!.postMessage(
      {
        type: "selection",
        item: { id: "third", documentId: "board", kind: "rectangle", title: "Box", metadata: {} },
      },
      [],
    );
    await vi.waitFor(() => expect(currentAppSelection(key)?.id).toBe("third"));
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toHaveLength(1);
  });

  scenario("keeps the target while the same board takes a click or hides and returns", async () => {
    const { first, token } = await sendPrompt();
    first.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
    first.port!.postMessage({ type: "canvas", target: null }, []);
    await settle(first, "hidden");
    first.hide();
    expect(await create(token)).toEqual({ applied: false, reason: "frame-hidden" });
    expect(sent).toEqual([]);
    first.show();
    first.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
    await settle(first, "back");
    expect(await create(token)).toEqual({ applied: true });
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toHaveLength(1);
  });

  scenario("moves to the reloaded board only while its elements are unchanged", async () => {
    for (const [revision, result] of [
      ["2f", { applied: true }],
      ["30", { applied: false, reason: "grant-revoked" }],
    ] as const) {
      const { first, token } = await sendPrompt();
      first.port!.postMessage(
        { type: "canvas", target, fingerprint: "2:1a2b", revision: "2f" },
        [],
      );
      await settle(first, "settled");
      first.stop();
      const second = mount();
      second.port!.postMessage(
        { type: "canvas", target: other, fingerprint: "2:1a2b", revision },
        [],
      );
      await settle(second, "m9");
      expect(await create(token)).toEqual(result);
      second.stop();
    }
  });

  scenario("does not move from a hidden board to its replacement", async () => {
    const { first, token } = await sendPrompt();
    first.port!.postMessage({ type: "canvas", target: null }, []);
    await settle(first, "hidden");
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(second, "m8");
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });

  scenario("revokes the target when another board returns after hiding", async () => {
    const { first, token } = await sendPrompt();
    first.port!.postMessage({ type: "canvas", target: null }, []);
    first.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(first, "replaced");
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });

  scenario("does not move to another thread", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(second, "m1");
    expect(await create(token, "other-thread")).toEqual({
      applied: false,
      reason: "grant-revoked",
    });
    expect(sent).toEqual([]);
  });

  scenario("does not move to another edition or origin", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount(location.protocol + "//excalidraw.artcraft.invalid");
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(second, "m2");
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });

  scenario("does not move when the next board shows up after the reload window", async () => {
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    const { first, token } = await sendPrompt();
    first.stop();
    vi.setSystemTime(new Date("2030-01-01T00:00:16Z"));
    try {
      const second = mount();
      second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
      await settle(second, "m3");
      expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    } finally {
      vi.setSystemTime(new Date());
    }
    expect(sent).toEqual([]);
  });

  scenario("does not move an expired create target", async () => {
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    const { first, token } = await sendPrompt();
    // The reload lands inside the window, but the target ran out of time in between.
    vi.setSystemTime(new Date("2030-01-01T00:04:58Z"));
    first.stop();
    vi.setSystemTime(new Date("2030-01-01T00:05:01Z"));
    try {
      const second = mount();
      second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
      await settle(second, "m4");
      expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    } finally {
      vi.setSystemTime(new Date());
    }
    expect(sent).toEqual([]);
  });

  scenario("keeps each chat's own target when another chat sends", async () => {
    const { token: first } = await sendPrompt();
    const second = await prepare("thread-2");
    // The second chat's send must not take the first chat's unspent target.
    expect(await create(first)).toEqual({ applied: true });
    expect(sent).toHaveLength(1);
    // That create changed the board, so the other chat's target no longer describes it.
    expect(await create(second, "thread-2")).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toHaveLength(1);
    expect(board).toEqual([arrow, codeWindow, expect.objectContaining({ type: "ellipse" })]);
  });

  scenario("lets a chat's newer send supersede its own earlier target", async () => {
    const { token: older } = await sendPrompt();
    const newer = await prepare("thread");
    expect(await create(older)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(await create(newer)).toEqual({ applied: true });
    expect(sent).toHaveLength(1);
  });

  // The toolbar chat never drew anything, so its target is still unspent when the HTTP chat sends.
  const twoChatsThenReload = async (older: string, newer: string, remount: string) => {
    vi.setSystemTime(new Date(older));
    const toolbar = await (async () => {
      sent.length = 0;
      board = [arrow, codeWindow];
      const first = mount();
      setEditor("excalidraw", true);
      first.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
      return { first, token: await prepare("toolbar") };
    })();
    vi.setSystemTime(new Date(newer));
    const http = await prepare("thread");
    vi.setSystemTime(new Date(remount));
    toolbar.first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(second, "remounted");
    return { toolbar: toolbar.token, http };
  };

  scenario("carries only the newest chat's target across a reload", async () => {
    const { toolbar, http } = await twoChatsThenReload(
      "2030-01-01T00:00:00Z",
      "2030-01-01T00:01:00Z",
      "2030-01-01T00:01:05Z",
    );
    expect(await create(toolbar, "toolbar")).toEqual({ applied: false, reason: "grant-revoked" });
    expect(await create(http)).toEqual({ applied: true });
    expect(board).toEqual([arrow, codeWindow, expect.objectContaining({ type: "ellipse" })]);
    expect(sent).toHaveLength(1);
  });

  scenario("drops an expired older target and still carries the newest", async () => {
    const { toolbar, http } = await twoChatsThenReload(
      "2030-01-01T00:00:00Z",
      "2030-01-01T00:04:00Z",
      "2030-01-01T00:05:05Z",
    );
    expect(await create(toolbar, "toolbar")).toEqual({ applied: false, reason: "grant-revoked" });
    expect(await create(http)).toEqual({ applied: true });
    expect(sent).toHaveLength(1);
  });

  scenario("carries neither target when two chats minted theirs at the same moment", async () => {
    const { toolbar, http } = await twoChatsThenReload(
      "2030-01-01T00:00:00Z",
      "2030-01-01T00:00:00Z",
      "2030-01-01T00:00:05Z",
    );
    expect(await create(toolbar, "toolbar")).toEqual({ applied: false, reason: "grant-revoked" });
    expect(await create(http)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });

  scenario("keeps the populated board intact through a sequential reload", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(second, "sequential");
    expect(await create(token)).toEqual({ applied: true });
    expect(board).toEqual([arrow, codeWindow, expect.objectContaining({ type: "ellipse" })]);
    expect(await readVisibleScene(visible)).toEqual({
      available: true,
      elements: board,
    });
  });

  scenario("tells unavailable, empty and a refused board apart on a read", async () => {
    // No editor chat is open.
    expect(await readVisibleScene(visible)).toEqual({
      available: false,
      reason: "no-editor-chat",
    });
    board = [];
    const first = mount();
    setEditor("excalidraw", true);
    // The guest has not announced a board yet.
    expect(await readVisibleScene(visible)).toEqual({ available: false, reason: "no-canvas" });
    expect(await readVisibleScene(() => false)).toEqual({
      available: false,
      reason: "not-visible",
    });
    first.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
    await settle(first, "announced");
    // A board with nothing on it answers, and says so.
    expect(await readVisibleScene(visible)).toEqual({ available: true, elements: [] });
    // A hidden frame never answers.
    first.frame.style.display = "none";
    expect(await readVisibleScene(visible)).toEqual({ available: false, reason: "hidden" });
    first.frame.style.display = "";
    // A guest that refuses names its own reason.
    first.refuse = "guest-stale-target";
    expect(await readVisibleScene(visible)).toEqual({
      available: false,
      reason: "guest-stale-target",
    });
  });

  scenario("does not move to a different board with the same origin", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "3:9f9f" }, []);
    await settle(second, "swapped");
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });

  scenario("does not move when the reloaded guest names no fingerprint", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other }, []);
    await settle(second, "unnamed");
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });

  scenario("keeps waiting through a guest that has no board yet", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: null }, []);
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    await settle(second, "late");
    expect(await create(token)).toEqual({ applied: true });
  });

  scenario("revokes the carried target when the reloaded board changes again", async () => {
    const { first, token } = await sendPrompt();
    first.stop();
    const second = mount();
    second.port!.postMessage({ type: "canvas", target: other, fingerprint: "2:1a2b" }, []);
    second.port!.postMessage({ type: "canvas", target, fingerprint: "2:1a2b" }, []);
    second.port!.postMessage(
      {
        type: "selection",
        item: { id: "after", documentId: "board", kind: "rectangle", title: "Box", metadata: {} },
      },
      [],
    );
    await vi.waitFor(() => expect(currentAppSelection(key)?.id).toBe("after"));
    expect(await create(token)).toEqual({ applied: false, reason: "grant-revoked" });
    expect(sent).toEqual([]);
  });
});

// Controlled fixture: an outstanding Confirm while the guest publishes a new canvas target.
// The guest rotates its target for any new scene array, so a harmless remeasure (same scene,
// new array) and a real intervening edit reach the host as the same message.
it.each([
  ["harmless remeasure", { type: "canvas", sameSnapshot: true }],
  ["real intervening edit", { type: "canvas" }],
])("reports the refusal when a %s lands during Confirm", async (_case, message) => {
  const origin = "https://excalidraw.com";
  const key = "editor:excalidraw";
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const guest = frame.contentWindow!;
  const sent: unknown[] = [];
  let port!: MessagePort;
  guest.postMessage = (_message: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (!(ports?.[0] instanceof MessagePort)) return;
    port = ports[0];
    port.onmessage = ({ data }) => {
      if (data.type !== "createContent") return;
      sent.push(data);
      port.postMessage({ type: "editResult", id: data.id, ok: true }, []);
    };
  };
  const clear = registerAppCaptureTarget({
    key,
    appId: "excalidraw",
    appName: "excalidraw",
    token: "mounted",
    kind: "editor-frame",
    getElement: () => frame,
  });
  const detach = attachEditorBridge(guest, "excalidraw", "Excalidraw", origin + "/")!;
  try {
    setEditor("excalidraw", true);
    window.dispatchEvent(
      new MessageEvent("message", { origin, source: guest, data: { channel: "excalidraw:ready" } }),
    );
    port.postMessage({ type: "canvas", target }, []);
    const context = await vi.waitFor(() => {
      const prepared = appViewContextForSend("Draw an orange circle", null, "test", new Set(), {
        editor: editorForSend("thread", "local"),
      });
      expect(prepared?.record.payload).toHaveProperty("createTarget");
      return prepared!;
    });
    context.markDelivered();
    const token = (context.record.payload as { createTarget: string }).createTarget;
    vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
      port.postMessage({ ...message, target: "22345678-abcd-4000-8012-123456789012" }, []);
      port.postMessage({
        type: "selection",
        item: { id: "after", documentId: "board", kind: "rectangle", title: "Box", metadata: {} },
      });
      await vi.waitFor(() => expect(currentAppSelection(key)?.id).toBe("after"));
      return true;
    });
    expect(
      await createVisibleContentResult(
        {
          operation: "createContent",
          target: token,
          confirm: true,
          elements: [{ type: "ellipse", x: 0, y: 0, width: 80, height: 80, color: "#ff8800" }],
        },
        "thread",
        "local",
        visible,
      ),
    ).toEqual({ applied: false, reason: "grant-revoked" });
    expect(requestConfirmDialog).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  } finally {
    vi.mocked(requestConfirmDialog).mockReset();
    detach();
    clear();
    frame.remove();
    port?.close();
    setEditor(null);
  }
});

it.each(["https://excalidraw.com", location.protocol + "//excalidraw.artcraft.invalid"])(
  "checks the active frame and user input for paste and Excalidraw links on %s",
  async (origin) => {
    const openExternal = vi.fn(async (_url: string) => true);
    const pasteAsText = vi.fn(async () => {});
    const approve = vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.stubGlobal("desktopBridge", { openExternal, pasteAsText });
    const isActive = vi.fn(() => false);
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: {
        get isActive() {
          return isActive();
        },
      },
    });
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const guest = frame.contentWindow!;
    let port!: MessagePort;
    const attach = () => {
      guest.postMessage = (_message: unknown, _origin?: unknown, ports?: Transferable[]) => {
        if (ports?.[0] instanceof MessagePort) port = ports[0];
      };
      const disconnect = attachEditorBridge(guest, "excalidraw", "Excalidraw", origin + "/")!;
      window.dispatchEvent(
        new MessageEvent("message", {
          origin,
          source: guest,
          data: { channel: "excalidraw:ready" },
        }),
      );
      return disconnect;
    };
    let detach = attach();
    const reload = async () => {
      const loaded = new Promise<void>((resolve) => {
        frame.addEventListener("load", () => resolve(), { once: true });
      });
      frame.srcdoc = "<!doctype html><title>Drawing</title>";
      await loaded;
      detach();
      port.close();
      expect(frame.contentWindow).toBe(guest);
      detach = attach();
    };
    try {
      setEditor("excalidraw");
      const send = (url: string) => port.postMessage({ type: "openLink", url });
      const plus = "https://plus.excalidraw.com/plus";
      const library = "https://libraries.excalidraw.com/";
      const paste = () => port.postMessage({ type: "paste", target });
      port.postMessage({ type: "canvas", target });
      frame.focus();
      paste();
      send(plus);
      await vi.waitFor(() => expect(isActive).toHaveBeenCalled());
      expect(approve).not.toHaveBeenCalled();
      isActive.mockReturnValue(true);
      paste();
      await vi.waitFor(() => expect(approve).toHaveBeenCalledOnce());
      expect(pasteAsText).not.toHaveBeenCalled();
      approve.mockReturnValue(true);
      paste();
      await vi.waitFor(() => expect(pasteAsText).toHaveBeenCalledOnce());
      approve.mockImplementationOnce(() => {
        setEditor(null);
        return true;
      });
      paste();
      await vi.waitFor(() => expect(approve).toHaveBeenCalledTimes(3));
      setEditor("excalidraw");
      port.postMessage({ type: "canvas", target: null });
      paste();
      send("https://libraries.excalidraw.com.example/");
      send(plus + "?redirect=elsewhere");
      send("https://app.excalidraw.com/other");
      send(plus);
      send("https://app.excalidraw.com/sign-up");
      send("https://github.com/excalidraw/excalidraw/issues");
      send("https://discord.gg/other");
      send("https://x.com/excalidraw");
      send("https://github.com/excalidraw/excalidraw");
      send("https://discord.gg/UexuTaE");
      send(library);
      await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(library));
      expect(pasteAsText).toHaveBeenCalledOnce();
      expect(openExternal.mock.calls).toEqual([
        [plus],
        ["https://app.excalidraw.com/sign-up"],
        ["https://x.com/excalidraw"],
        ["https://github.com/excalidraw/excalidraw"],
        ["https://discord.gg/UexuTaE"],
        [library],
      ]);

      function ErrorLine() {
        return useWorkspaceAppError();
      }
      await using screen = await render(createElement(ErrorLine), { router: false });
      const destinations = openExternal.mock.calls.map(([link]) => link);
      const result = async (link: string, opened: boolean) => {
        openExternal.mockClear().mockResolvedValueOnce(opened);
        send(link);
        await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
      };
      for (const link of destinations) {
        const first = Promise.withResolvers<boolean>();
        openExternal.mockClear().mockReturnValueOnce(first.promise);
        send(link);
        send(link);
        await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
        await act(async () => {
          first.resolve(false);
          await first.promise;
        });
        expect(screen.container.textContent).toBe("");
      }
      for (const link of destinations) {
        await result(link, false);
        expect(screen.container.textContent).toBe("Unable to open link.");
        await reload();
        await result(link, true);
        expect.soft(screen.container.textContent, link).toBe("");
      }
      const oldSuccess = Promise.withResolvers<boolean>();
      openExternal.mockClear().mockReturnValueOnce(oldSuccess.promise);
      send(library);
      await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
      await reload();
      await result(library, false);
      await act(async () => {
        oldSuccess.resolve(true);
        await oldSuccess.promise;
      });
      expect(screen.container.textContent).toBe("Unable to open link.");
      await result(plus, true);
      expect(screen.container.textContent).toBe("Unable to open link.");
      await result(library, true);
      expect(screen.container.textContent).toBe("");
      await result(library, false);
      await act(() => reportWorkspaceAppError("Another error"));
      await reload();
      await result(library, true);
      expect(screen.container.textContent).toBe("Another error");
      await result(library, false);
      await act(() => reportWorkspaceAppError("Unable to open link."));
      await result(library, true);
      expect(screen.container.textContent).toBe("Unable to open link.");
    } finally {
      reportWorkspaceAppError(null);
      approve.mockRestore();
      detach();
      port?.close();
      frame.remove();
      setEditor(null);
      Reflect.deleteProperty(navigator, "userActivation");
      vi.unstubAllGlobals();
    }
  },
);

it.each(["https://excalidraw.com", location.protocol + "//excalidraw.artcraft.invalid"])(
  "only opens diagram chat from the focused managed drawing at %s",
  async (origin) => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const guest = frame.contentWindow!;
    const active = vi.fn(() => false);
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: {
        get isActive() {
          return active();
        },
      },
    });
    const create = vi.fn();
    const unregister = registerMenuAction("chat.new", create);
    const detach = attachEditorBridge(guest, "excalidraw", "Excalidraw", origin + "/")!;
    const open = (source: Window = guest, from = origin) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          origin: from,
          data: { channel: "excalidraw:diagram-chat" },
        }),
      );
    try {
      setEditor("excalidraw");
      frame.focus();
      open();
      active.mockReturnValue(true);
      open(window);
      open(guest, "https://other.invalid");
      frame.blur();
      open();
      frame.focus();
      setEditor("figcraft");
      open();
      expect(create).not.toHaveBeenCalled();
      setEditor("excalidraw");
      open();
      if (origin === "https://excalidraw.com") {
        expect(create).not.toHaveBeenCalled();
        return;
      }
      expect(activeEditorChat()).toBe("excalidraw");
      expect(create).toHaveBeenCalledExactlyOnceWith();
      toggleEditorChat();
      expect(activeEditorChat()).toBeNull();
      const draft = document.createElement("textarea");
      draft.className = "chat-composer-lane";
      draft.value = "existing draft";
      const stop = subscribeSnapShotComposerFocus(window, () => draft.focus());
      try {
        open();
        expect(activeEditorChat()).toBe("excalidraw");
        document.body.append(draft);
        await vi.waitFor(() => expect(document.activeElement).toBe(draft));
        expect(draft.value).toBe("existing draft");
      } finally {
        stop();
        draft.remove();
        frame.focus();
      }
      expect(create).toHaveBeenCalledOnce();
      setEditor("excalidraw", true, { source: "checkout" });
      open();
      expect(activeEditorChat()).toBe("excalidraw");
      expect(create).toHaveBeenCalledTimes(2);
      setEditor("excalidraw");
      detach();
      open();
      expect(create).toHaveBeenCalledTimes(2);
    } finally {
      unregister();
      detach();
      frame.remove();
      setEditor(null);
      Reflect.deleteProperty(navigator, "userActivation");
    }
  },
);

it("publishes Excalidraw's selected elements as a chip and clears it on deselect and detach", async () => {
  const origin = "https://excalidraw.com";
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const guest = frame.contentWindow!;
  let port!: MessagePort;
  guest.postMessage = (_message: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (ports?.[0] instanceof MessagePort) port = ports[0];
  };
  const detach = attachEditorBridge(guest, "excalidraw", "Excalidraw", origin + "/")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      origin,
      source: guest,
      data: { channel: "excalidraw:ready" },
    }),
  );
  const key = "editor:excalidraw";
  const item = {
    id: "box",
    documentId: "board",
    kind: "rectangle",
    title: "Rectangle · 'Login'",
    metadata: {
      count: 1,
      types: "rectangle",
      elementIds: "box",
      text: "Login",
      bounds: "10,20,100,50",
    },
  };
  try {
    setEditor("excalidraw");
    port.postMessage({ type: "selection", item });
    await vi.waitFor(() => expect(currentAppSelection(key)?.title).toBe(item.title));
    const chip = currentAppSelection(key)!;
    expect(chip).toMatchObject({ appId: "excalidraw", kind: "rectangle", metadata: item.metadata });
    const context = appViewContextForSend("draw", null, "side-chat", new Set(), {
      selectedItem: chip,
    });
    const payload = JSON.stringify(context?.record.payload);
    expect(payload).toContain("elementIds");
    expect(payload).toContain("Login");
    dismissAppSelection(chip, "side-chat");
    expect(currentAppSelection(key, "side-chat")).toBeNull();
    port.postMessage({ type: "selection", item: null });
    await vi.waitFor(() => expect(currentAppSelection(key)).toBeNull());
    port.postMessage({ type: "selection", item });
    await vi.waitFor(() => expect(currentAppSelection(key)).not.toBeNull());
    detach();
    expect(currentAppSelection(key)).toBeNull();
  } finally {
    detach();
    frame.remove();
    port?.close();
    setEditor(null);
  }
});

it("indexes installed FigCraft source mods by Store title across package updates", async () => {
  const { desktopSourcePackages } = await import("@agent-native/shell/sourcePackages");
  const packages = desktopSourcePackages.filter(({ manifest }) => manifest.app === "figcraft");
  const items = packages.map(({ manifest, patchId }) => ({
    appId: "figcraft",
    id: "figcraft:" + patchId,
    name: manifest.title,
    description: manifest.description,
    installed: true,
    canUndo: true,
    phase: "installed" as const,
  }));
  const actions = figcraftActions(items, []);
  expect(packages.length).toBeGreaterThan(1);
  for (const { manifest } of packages) {
    expect(actions).toContainEqual([manifest.id, manifest.title, manifest.description]);
  }
  expect(
    figcraftActions(
      items.map((item) => ({ ...item, installed: false })),
      [],
    ),
  ).toEqual(figcraftActions([], []));
});

it("uses the downloaded package identity only after the FigCraft tab reloads", async () => {
  const { noteModChanges, settleTabMods, subscribeEditorModLoad } = await import("./library");
  const app = editors.find((entry) => entry.id === "figcraft")!;
  await acquire(app, "get");
  setEditor(app.id);
  const item = {
    appId: app.id,
    id: "figcraft:downloaded-version",
    packageId: "figcraft-simulate-colorblindness",
    name: "Simulate colorblindness",
    description: "View menu",
    installed: true,
    canUndo: true,
    phase: "installed" as const,
  };
  const snapshots: string[][][] = [];
  const stop = subscribeEditorModLoad(app.id, () => snapshots.push(figcraftActions([item], [])));
  try {
    noteModChanges([item]);
    expect(snapshots.at(-1)).toEqual(figcraftActions([], []));
    settleTabMods(app.id, new Set([item.id]));
    expect(snapshots.at(-1)).toContainEqual([item.packageId, item.name, item.description]);
  } finally {
    stop();
    closeEditor(app.id);
  }
});
