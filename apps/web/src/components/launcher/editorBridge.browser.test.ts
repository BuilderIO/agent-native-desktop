import { createElement } from "react";
import { act, render } from "../../../test/render";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { bindSelectedItem } from "~/lib/selectedItem";
import {
  currentAppDocument,
  reportWorkspaceAppError,
  useWorkspaceAppError,
  currentAppSelection,
  registerAppCaptureTarget,
  registerWorkspaceAppAssistantMentions,
} from "@agent-native/shell";
import { expect, it, vi } from "vite-plus/test";
import { appViewContextForSend } from "~/lib/appViewContext";
import {
  attachEditorBridge,
  editVisibleSelection,
  editorForSend,
  createVisibleContent,
  grantSelectedChartRead,
  readSelectedChart,
} from "./editorBridge";
import { subscribeSnapShotComposerFocus } from "~/lib/desktopSnapShot";
import { registerMenuAction } from "~/shortcuts/dispatcher";
import { activeEditorChat, setAppPaneHidden, setEditor, toggleEditorChat } from "./library";
import { requestConfirmDialog } from "~/confirmDialog";

vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

const target = "12345678-abcd-4000-8012-123456789012";
const edit = {
  operation: "editSelection",
  name: "Hero",
  opacity: 0.4,
  target,
  confirm: false,
} as const;
const visible = () => true;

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
        expect(await editVisibleSelection({ ...edit, fill: "#800080" }, visible)).toBe(false);
      expect(await editVisibleSelection(edit, () => false)).toBe(false);
      toggleEditorChat();
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      setEditor("other", true);
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      setEditor(id, true);
      const confirm = vi.mocked(requestConfirmDialog).mockClear();
      const supervised = { ...edit, confirm: true };
      setAppPaneHidden(true);
      hideFrame();
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      expect(await editVisibleSelection(supervised, visible)).toBe(false);
      expect(confirm).not.toHaveBeenCalled();
      setAppPaneHidden(false);
      hideFrame = showFrame();
      confirm.mockImplementationOnce(async () => {
        hideFrame();
        hideFrame = showFrame();
        return true;
      });
      expect(await editVisibleSelection(supervised, visible)).toBe(false);
      confirm.mockImplementationOnce(async () => {
        frame.hidden = true;
        return true;
      });
      expect(await editVisibleSelection(supervised, visible)).toBe(false);
      frame.hidden = false;
      expect(delivered).toEqual([]);
      confirm.mockClear();
      const decision = Promise.withResolvers<boolean>();
      confirm.mockReturnValueOnce(decision.promise);
      const pending = editVisibleSelection(supervised, visible);
      const duplicate = editVisibleSelection(supervised, visible);
      const concurrent = editVisibleSelection(edit, visible);
      decision.resolve(false);
      expect(await Promise.all([pending, duplicate, concurrent])).toEqual([false, false, false]);
      expect(confirm).toHaveBeenCalledOnce();
      expect(delivered).toEqual([]);
      vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
        await select("b", "12345678-abcd-4000-8012-123456789013");
        return true;
      });
      expect(await editVisibleSelection({ ...edit, confirm: true }, visible)).toBe(false);
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      expect(delivered).toEqual([]);
      const fresh = currentAppSelection("editor:" + id)!.metadata.editTarget as string;
      confirm.mockClear().mockResolvedValueOnce(true);
      const retry = { ...supervised, target: fresh };
      const approved = editVisibleSelection(retry, visible);
      const repeated = editVisibleSelection(retry, visible);
      expect(await Promise.all([approved, repeated])).toEqual([true, false]);
      expect(confirm).toHaveBeenCalledOnce();
      unbind?.();
      expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toBe(false);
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
          expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toBe(false);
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

it.each(["figcraft", "photocraft"])(
  "delivers explicit mentions in %s without an always-on bot",
  async (id) => {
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
      id,
      id,
      location.protocol + "//" + id + ".artcraft.invalid/",
    )!;
    const mention = {
      handle: "editor-pi",
      prompt: "What color?",
      source: "session:7:layer-2",
      deliveryId: "post",
    };
    try {
      setEditor(id);
      await vi.waitFor(() =>
        expect(received).toContainEqual({
          type: "assistants",
          assistants: [{ name: "Local", handle: "editor-pi" }],
        }),
      );
      if (id === "photocraft") {
        port.postMessage({ type: "mention", mention, id: 1 });
        await vi.waitFor(() =>
          expect(received).toContainEqual({ type: "result", id: 1, ok: false }),
        );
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
      port.postMessage({ type: "mention", mention, id: 2 });
      await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 2, ok: true }));
      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        id,
        "editor:" + id,
        expect.objectContaining({ editorProvider: "pi", prompt: "What color?" }),
      );
    } finally {
      detach();
      stop();
      port.close();
      setEditor(null);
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

it("reads the selected PostHog chart back only for its own live mention discussion", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const guest = frame.contentWindow!;
  let port!: MessagePort;
  guest.postMessage = (_msg: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (ports?.[0] instanceof MessagePort) port = ports[0];
  };
  const clear = registerAppCaptureTarget({
    key: "editor:posthog",
    appId: "posthog",
    appName: "PostHog",
    token: "mounted",
    kind: "editor-frame",
    getElement: () => frame,
  });
  const detach = attachEditorBridge(
    guest,
    "posthog",
    "PostHog",
    location.protocol + "//posthog.artcraft.invalid/",
  )!;
  const select = (id: string | null) =>
    port.postMessage({
      type: "selection",
      documentId: "7",
      item:
        id === null
          ? null
          : {
              id,
              documentId: "7",
              title: "Chart " + id,
              kind: "insight",
              metadata: { interval: "week" },
            },
    });
  const source = "session:7:insight-2";
  const mentioned = new AbortController();
  const start = new Date("2026-12-15T12:00:00Z");
  vi.setSystemTime(start);
  try {
    setEditor("posthog");
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")).not.toBeNull());
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    grantSelectedChartRead("editor:posthog", "thread-a", source, mentioned.signal);
    expect(readSelectedChart("thread-a")).toEqual({
      selected: true,
      title: "Chart 2",
      kind: "insight",
      metadata: { interval: "week" },
    });
    // Another chat and a grant for another editor read nothing.
    expect(readSelectedChart("thread-b")).toEqual({ selected: false });
    grantSelectedChartRead("editor:figcraft", "thread-c", source, mentioned.signal);
    expect(readSelectedChart("thread-c")).toEqual({ selected: false });
    // A hidden app is no longer the active PostHog app.
    const rects = vi.spyOn(frame, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    rects.mockRestore();
    // Deselecting ends the grant: selecting the chart again needs a new mention.
    select(null);
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")).toBeNull());
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("2"));
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    // Moving to another chart ends it as well.
    grantSelectedChartRead("editor:posthog", "thread-a", source, mentioned.signal);
    select("3");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("3"));
    select("2");
    await vi.waitFor(() => expect(currentAppSelection("editor:posthog")?.id).toBe("2"));
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    // The grant lapses after five minutes.
    grantSelectedChartRead("editor:posthog", "thread-a", source, mentioned.signal);
    expect(readSelectedChart("thread-a")).toMatchObject({ selected: true });
    vi.setSystemTime(new Date(start.getTime() + 300_001));
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    vi.setSystemTime(start);
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
    // Closing the guest frame revokes the grant that was alive at that moment.
    grantSelectedChartRead("editor:posthog", "thread-a", source, mentioned.signal);
    expect(readSelectedChart("thread-a")).toMatchObject({ selected: true });
    mentioned.abort();
    expect(readSelectedChart("thread-a")).toEqual({ selected: false });
  } finally {
    vi.useRealTimers();
    detach();
    clear();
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
        if (data.type === "assistants" && app !== "excalidraw") return;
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
    const elements = [
      ...(app === "figcraft" ? frames : []),
      ...(app === "excalidraw" ? [arrow] : []),
      { type: "ellipse", x: 10, y: 10, width: 120, height: 120, color: "#ff8800" },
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
      const initial = payload();
      expect(initial).toMatchObject({
        note: expect.stringContaining("agent_native_create_content"),
        selection: "",
      });
      const token = initial?.createTarget;
      if (app === "excalidraw") {
        expect(initial).toMatchObject({ note: expect.stringContaining("arrows directly") });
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
      const stop = subscribeSnapShotComposerFocus(() => draft.focus());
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
