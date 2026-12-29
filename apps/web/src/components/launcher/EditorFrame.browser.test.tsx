import { cancelGuestFrameFocus, requestGuestFrameFocus } from "@agent-native/shell";
import { reloadEditorFrame } from "@agent-native/shell/unsavedEditors";
import { settleTabMods } from "./library";
import { refreshPhotoCraft } from "./editorDirty";
import { framePaintScript } from "@t3tools/shared/framePaint";
import { expect, it, vi } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EditorFrame, useFigcraftTabs } from "./FigcraftTabs";

const shown = vi.hoisted(() => [] as Array<{ url: string; content: string }>);
vi.mock("./library", async (importOriginal) => {
  const library = await importOriginal<typeof import("./library")>();
  return {
    ...library,
    settleTabMods: vi.fn(),
    noteFramePainted: vi.fn((appId: string, url: string) => {
      const frame = document.querySelector<HTMLIFrameElement>("iframe[data-launcher-app-frame]");
      shown.push({
        url,
        content: frame?.contentDocument?.getElementById("root")?.textContent ?? "",
      });
      library.noteFramePainted(appId, url);
    }),
  };
});

it("releases keyboard focus when an editor hides and keeps its document mounted", async () => {
  const editor = (visible: boolean) => (
    <div hidden={!visible}>
      <EditorFrame
        editorId="filmcraft"
        name="FilmCraft"
        url="about:blank"
        unified={false}
        appearance={undefined}
        visible={visible}
      />
    </div>
  );
  await using screen = await render(editor(true));
  const frame = screen.container.querySelector("iframe")!;
  frame.focus();
  expect(document.activeElement).toBe(frame);
  await screen.rerender(editor(false));
  expect(document.activeElement).not.toBe(frame);
  await screen.rerender(editor(true));
  expect(screen.container.querySelector("iframe")).toBe(frame);
});

it("grants write only to the Excalidraw and local FigCraft frames without enabling popups", async () => {
  const local = location.protocol + "//excalidraw.artcraft.invalid/";
  // FigCraft copies inside its own copy event, so Cmd+C needs the frame to allow writes.
  const figcraft = location.protocol + "//figcraft.artcraft.invalid/";
  const editor = (editorId: string, url: string) => (
    <EditorFrame
      editorId={editorId}
      name={editorId}
      url={url}
      unified={false}
      appearance={undefined}
      visible
    />
  );
  await using screen = await render(editor("excalidraw", "about:blank"));
  const frame = screen.container.querySelector("iframe")!;
  for (const [id, url, allowed] of [
    ["excalidraw", local, true],
    ["excalidraw", "about:blank", false],
    ["excalidraw", local + "other", false],
    ["filmcraft", local, false],
    ["figcraft", figcraft, true],
    ["figcraft", "about:blank", false],
    ["figcraft", figcraft + "other", false],
    ["excalidraw", figcraft, false],
  ] as const) {
    await screen.rerender(editor(id, url));
    expect(frame.allow).toBe(allowed ? "clipboard-write 'src'" : "");
    expect(frame.sandbox.contains("allow-popups")).toBe(false);
  }
});

it("reopens a rebuilt edition at the page its guest last reported", async () => {
  const guest = location.protocol + "//posthog.artcraft.invalid";
  const editor = (url: string) => (
    <EditorFrame
      editorId="posthog"
      name="PostHog"
      url={url}
      unified={false}
      appearance="dark"
      visible
    />
  );
  const report = (frame: HTMLIFrameElement, route: string, origin = guest) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { channel: "artcraft:route", route },
        origin,
        source: frame.contentWindow,
      }),
    );
  {
    await using screen = await render(editor(guest + "/"));
    const frame = screen.container.querySelector("iframe")!;
    expect(frame.getAttribute("allow")).toBe("fullscreen 'src'");
    expect(frame.getAttribute("src")).toBe(guest + "/?control");
    report(frame, "/project/1/dashboard/7?control&tab=a#panel");
    report(frame, "//elsewhere.test/");
    report(frame, "/login?next=%2F");
    report(frame, "/project/1/ignored", "https://other.test");
  }
  {
    await using screen = await render(editor(guest + "/"));
    expect(screen.container.querySelector("iframe")!.getAttribute("src")).toBe(
      guest + "/project/1/dashboard/7?tab=a&control#panel",
    );
  }
  await using screen = await render(editor("https://us.posthog.com/"));
  expect(screen.container.querySelector("iframe")!.hasAttribute("allow")).toBe(false);
  expect(screen.container.querySelector("iframe")!.getAttribute("src")).toBe(
    "https://us.posthog.com/?control",
  );
});

it("counts a reloaded editor as painted only once its delayed hydration shows content", async () => {
  const page =
    '<!doctype html><body><main id="root"></main><script>setTimeout(() => {' +
    'document.getElementById("root").textContent = "Hydrated editor";}, 400);</script>' +
    framePaintScript(location.origin) +
    "</body>";
  const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
  await using _screen = await render(
    <EditorFrame
      editorId="filmcraft"
      name="FilmCraft"
      url={url}
      unified={false}
      appearance={undefined}
      visible
    />,
  );
  const paints = () => shown.filter((paint) => paint.url === url);
  await vi.waitFor(() => expect(paints()).toHaveLength(1), { timeout: 5000 });
  expect(paints()[0]?.content).toBe("Hydrated editor");
  URL.revokeObjectURL(url);
});

it("pushes the current appearance again when the editor reloads itself in place", async () => {
  const url = location.origin + "/__editor-reload__/";
  await using screen = await render(
    <EditorFrame
      editorId="deckcraft"
      name="DeckCraft"
      url={url}
      unified={false}
      appearance="dark"
      visible
    />,
  );
  const frame = screen.container.querySelector("iframe")!;
  const themes: string[][] = [];
  frame.addEventListener("load", () => {
    const received: string[] = [];
    themes.push(received);
    frame.contentWindow!.addEventListener("message", (event) => {
      if (event.data?.channel === "artcraft:appearance") received.push(event.data.theme);
    });
  });
  await vi.waitFor(() => expect(themes).toEqual([["dark"]]), { timeout: 5000 });
  // Reload App replaces the guest document at the same address without touching the iframe.
  frame.contentWindow!.location.replace(frame.src);
  await vi.waitFor(() => expect(themes).toEqual([["dark"], ["dark"]]), { timeout: 5000 });
});

it("keeps unsaved PhotoCraft work on return, then refreshes the saved frame once and settles on paint", async () => {
  const html = `<!doctype html><body>PhotoCraft<script>
    window.addEventListener("message", ({ data }) => {
      if (data.channel !== "photocraft:dirty") return;
      parent.postMessage({...data, dirty: document.body.dataset.saved !== "true"}, location.origin);
    });
    </script>${framePaintScript(location.origin)}</body>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const pending = new Set(["photocraft:darkroom"]);
  const editor = (visible: boolean, changes = pending) => (
    <EditorFrame
      editorId="photocraft"
      name="PhotoCraft"
      url={url}
      unified={false}
      appearance={undefined}
      visible={visible}
      pending={changes}
    />
  );
  try {
    vi.mocked(settleTabMods).mockClear();
    await using screen = await render(editor(false));
    const frame = screen.container.querySelector("iframe")!;
    await vi.waitFor(() => expect(shown.some((paint) => paint.url === url)).toBe(true));
    const old = frame.contentDocument!;
    expect(frame.dataset.unsavedChanges).toBeUndefined();
    const probe = vi.spyOn(frame.contentWindow!, "postMessage");
    await screen.rerender(editor(true, new Set(["cancelled-trial"])));
    expect(probe).not.toHaveBeenCalledWith(
      expect.objectContaining({ channel: "photocraft:dirty" }),
      expect.anything(),
    );
    probe.mockRestore();
    await screen.rerender(editor(true));
    await vi.waitFor(() => expect(frame.dataset.unsavedChanges).toBe("true"));
    expect(await refreshPhotoCraft(() => true)).toBe(false);
    expect(frame.contentDocument).toBe(old);
    expect(settleTabMods).not.toHaveBeenCalled();
    old.body.dataset.saved = "true";
    expect(await refreshPhotoCraft(() => false)).toBe(false);
    await screen.rerender(editor(false));
    await screen.rerender(editor(true));
    await vi.waitFor(() =>
      expect(settleTabMods).toHaveBeenCalledExactlyOnceWith("photocraft", pending),
    );
    expect(frame.contentDocument).not.toBe(old);
    expect(screen.container.querySelector("iframe")).toBe(frame);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("acknowledges only the changes pending when keyboard reload started", async () => {
  const url = URL.createObjectURL(
    new Blob(["<body>PhotoCraft" + framePaintScript(location.origin)], { type: "text/html" }),
  );
  const editor = (pending: Set<string>) => (
    <EditorFrame
      editorId="photocraft"
      name="PhotoCraft"
      url={url}
      unified={false}
      appearance={undefined}
      visible={false}
      pending={pending}
    />
  );
  try {
    vi.mocked(settleTabMods).mockClear();
    const first = new Set(["photocraft:darkroom"]);
    await using screen = await render(editor(first));
    await vi.waitFor(() => expect(shown.some((paint) => paint.url === url)).toBe(true));
    const frame = screen.container.querySelector("iframe")!;
    reloadEditorFrame(frame);
    await screen.rerender(editor(new Set([...first, "photocraft:history"])));
    await vi.waitFor(() =>
      expect(settleTabMods).toHaveBeenCalledExactlyOnceWith("photocraft", first),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
});

function crossSiteGuestHtml(tag: string) {
  // Mirrors EditorFocusGuest's guard: startup focus only succeeds while the frame has keyboard focus,
  // and canvas focus follows a real window focus event inside the guest.
  return `<!doctype html><body><canvas id="c" tabindex="0"></canvas><script>
    const tag = ${JSON.stringify(tag)};
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      if (document.hasFocus()) focus.call(this, options);
    };
    window.focus = () => {};
    window.addEventListener("focus", () => {
      if (document.activeElement === document.body) document.querySelector("canvas")?.focus();
      parent.postMessage({ channel: "test:guest", tag, type: "focus" }, "*");
    });
    window.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && (event.key.toLowerCase() === "o" || event.key.toLowerCase() === "s")) {
        event.preventDefault();
      }
      parent.postMessage(
        {
          channel: "test:guest",
          tag,
          type: "keydown",
          key: event.key,
          meta: event.metaKey,
          active: navigator.userActivation?.isActive === true,
        },
        "*",
      );
    });
    window.addEventListener("message", (event) => {
      if (event.data === "self-reload") location.reload();
    });
    document.querySelector("canvas").focus();
    window.addEventListener("load", () => {
      parent.postMessage({ channel: "test:guest", tag, type: "ready" }, "*");
    });
  </script></body>`;
}

type GuestMessage = {
  channel: "test:guest";
  tag: string;
  type: "ready" | "focus" | "keydown" | "closed";
  key?: string;
  meta?: boolean;
  active?: boolean;
  id?: number;
};

it("delivers the first Cmd+O and Cmd+S once across sites on open, after a background reload, and on Reload App", async () => {
  const url = "http://cmd-o-open.guest.test/";
  const messages: GuestMessage[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.channel === "test:guest") messages.push(event.data as GuestMessage);
  };
  await commands.routeCrossSiteHtml(url, crossSiteGuestHtml("deckcraft"));
  window.addEventListener("message", onMessage);
  window.focus();
  try {
    const view = (frameKey: number) => (
      <div>
        <button type="button" onClick={() => requestGuestFrameFocus("deckcraft")}>
          Open DeckCraft
        </button>
        <div style={{ width: 200, height: 120, position: "relative" }}>
          <EditorFrame
            key={frameKey}
            editorId="deckcraft"
            name="DeckCraft"
            url={url}
            unified={false}
            appearance={undefined}
            visible
          />
        </div>
      </div>
    );
    requestGuestFrameFocus("deckcraft");
    await using screen = await render(view(0));
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "ready")).toHaveLength(1));
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "focus")).toHaveLength(1));
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await userEvent.keyboard("{Meta>}s{/Meta}");
    await vi.waitFor(() =>
      expect(
        messages.filter((m) => m.type === "keydown" && (m.key === "o" || m.key === "s")),
      ).toEqual([
        {
          channel: "test:guest",
          tag: "deckcraft",
          type: "keydown",
          key: "o",
          meta: true,
          active: true,
        },
        {
          channel: "test:guest",
          tag: "deckcraft",
          type: "keydown",
          key: "s",
          meta: true,
          active: true,
        },
      ]),
    );
    // Background/agent edition remount without a user wish must not poison the next manual open.
    await screen.rerender(view(1));
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "ready")).toHaveLength(2));
    await userEvent.click(screen.container.querySelector("button")!);
    await screen.rerender(view(2));
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "ready")).toHaveLength(3));
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "focus").length).toBeGreaterThanOrEqual(2),
    );
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "keydown" && m.key === "o")).toHaveLength(2),
    );
    // User-initiated Reload App records the wish before the reload starts and delivers once on load.
    const frame = screen.container.querySelector("iframe")!;
    requestGuestFrameFocus(frame, { waitForLoad: true });
    reloadEditorFrame(frame);
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "ready")).toHaveLength(4));
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "keydown" && m.key === "o")).toHaveLength(3),
    );
  } finally {
    cancelGuestFrameFocus();
    window.removeEventListener("message", onMessage);
    await commands.unrouteCrossSiteHtml(url);
  }
});

it("keeps real keystrokes in the chat, on a button, or in another app across unrequested reloads, inert/hidden overlays, and cancelled Reload App", async () => {
  const appAUrl = "http://app-a.guest.test/";
  const appBUrl = "http://app-b.guest.test/";
  const messages: GuestMessage[] = [];
  const buttonKeys: string[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.channel === "test:guest") messages.push(event.data as GuestMessage);
  };
  await commands.routeCrossSiteHtml(appAUrl, crossSiteGuestHtml("app-a"));
  await commands.routeCrossSiteHtml(appBUrl, crossSiteGuestHtml("app-b"));
  window.addEventListener("message", onMessage);
  try {
    const view = (opts: { inertB?: boolean; hiddenB?: boolean; bKey?: number }) => (
      <div>
        <textarea data-testid="composer-editor" aria-label="Chat" />
        <button type="button" onKeyDown={(e) => buttonKeys.push(e.key)}>
          Desktop action
        </button>
        <div style={{ width: 200, height: 120, position: "relative" }}>
          <EditorFrame
            editorId="deckcraft"
            name="DeckCraft"
            url={appAUrl}
            unified={false}
            appearance={undefined}
            visible
          />
        </div>
        <div
          inert={opts.inertB || undefined}
          hidden={opts.hiddenB || undefined}
          style={{ width: 200, height: 120, position: "relative" }}
        >
          <EditorFrame
            key={opts.bKey ?? 0}
            editorId="gridcraft"
            name="GridCraft"
            url={appBUrl}
            unified={false}
            appearance={undefined}
            visible
          />
        </div>
      </div>
    );
    await using screen = await render(view({}));
    const composer = screen.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="composer-editor"]',
    )!;
    const button = screen.container.querySelector<HTMLButtonElement>("button")!;
    const frames = () => Array.from(screen.container.querySelectorAll<HTMLIFrameElement>("iframe"));
    await vi.waitFor(() => {
      expect(messages.some((m) => m.tag === "app-a" && m.type === "ready")).toBe(true);
      expect(messages.some((m) => m.tag === "app-b" && m.type === "ready")).toBe(true);
    });

    // 1. Typing in chat stays in chat across an unrequested self-reload and a background reload.
    composer.focus();
    frames()[1]!.contentWindow!.postMessage("self-reload", "*");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(2),
    );
    reloadEditorFrame(frames()[1]!);
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(3),
    );
    await userEvent.keyboard("hi");
    expect(composer.value).toBe("hi");
    expect(messages.filter((m) => m.tag === "app-b" && m.type === "keydown")).toEqual([]);

    // 2. Keys on a Desktop button stay there across a self-reload, inert parent (Mods overlay),
    //    hidden parent, background edition remount, and a Reload App cancelled during unsaved-work flush.
    button.focus();
    frames()[1]!.contentWindow!.postMessage("self-reload", "*");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(4),
    );
    requestGuestFrameFocus("gridcraft");
    await screen.rerender(view({ inertB: true, bKey: 1 }));
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(5),
    );
    await userEvent.keyboard("a");
    expect(document.activeElement).toBe(button);
    requestGuestFrameFocus("gridcraft");
    await screen.rerender(view({ hiddenB: true, bKey: 2 }));
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(6),
    );
    await userEvent.keyboard("b");
    expect(document.activeElement).toBe(button);
    await screen.rerender(view({ bKey: 3 }));
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(7),
    );
    await userEvent.keyboard("c");
    expect(document.activeElement).toBe(button);
    // Start Reload App (wish recorded before flush), then move to the button and press a key before reload fires.
    requestGuestFrameFocus(frames()[1]!, { waitForLoad: true });
    await userEvent.click(button);
    await userEvent.keyboard("d");
    reloadEditorFrame(frames()[1]!);
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(8),
    );
    await userEvent.keyboard("e");
    expect(document.activeElement).toBe(button);
    expect(buttonKeys).toEqual(["a", "b", "c", "d", "e"]);
    expect(messages.filter((m) => m.tag === "app-b" && m.type === "keydown")).toEqual([]);

    // 3. Typing in another cross-site app (app-a) stays there when app-b self-reloads.
    frames()[0]!.focus();
    frames()[0]!.contentWindow!.focus();
    await vi.waitFor(() => expect(document.activeElement).toBe(frames()[0]));
    frames()[1]!.contentWindow!.postMessage("self-reload", "*");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "app-b" && m.type === "ready")).toHaveLength(9),
    );
    await userEvent.keyboard("z");
    await vi.waitFor(() =>
      expect(
        messages.filter((m) => m.tag === "app-a" && m.type === "keydown" && m.key === "z"),
      ).toHaveLength(1),
    );
    expect(messages.filter((m) => m.tag === "app-b" && m.type === "keydown")).toEqual([]);
  } finally {
    cancelGuestFrameFocus();
    window.removeEventListener("message", onMessage);
    await commands.unrouteCrossSiteHtml(appAUrl);
    await commands.unrouteCrossSiteHtml(appBUrl);
  }
});

it("cancels a pending cross-site opening when the user clicks or types elsewhere before load finishes", async () => {
  const slowUrl = "http://slow-open.guest.test/";
  const messages: GuestMessage[] = [];
  const buttonKeys: string[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.channel === "test:guest") messages.push(event.data as GuestMessage);
  };
  await commands.holdCrossSiteHtml(slowUrl, crossSiteGuestHtml("slow-app"));
  window.addEventListener("message", onMessage);
  window.focus();
  try {
    requestGuestFrameFocus("pdfcraft");
    await using screen = await render(
      <div>
        <button type="button" onKeyDown={(e) => buttonKeys.push(e.key)}>
          Other control
        </button>
        <div style={{ width: 200, height: 120, position: "relative" }}>
          <EditorFrame
            editorId="pdfcraft"
            name="PdfCraft"
            url={slowUrl}
            unified={false}
            appearance={undefined}
            visible
          />
        </div>
      </div>,
    );
    const button = screen.container.querySelector<HTMLButtonElement>("button")!;
    // User moves to a Desktop button and presses a key while the cross-site frame is still loading.
    await userEvent.click(button);
    await userEvent.keyboard("k");
    await commands.releaseCrossSiteHtml(slowUrl);
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.tag === "slow-app" && m.type === "ready")).toHaveLength(1),
    );
    await userEvent.keyboard("m");
    expect(document.activeElement).toBe(button);
    expect(buttonKeys).toEqual(["k", "m"]);
    expect(messages.filter((m) => m.tag === "slow-app" && m.type === "keydown")).toEqual([]);
  } finally {
    cancelGuestFrameFocus();
    window.removeEventListener("message", onMessage);
    await commands.unrouteCrossSiteHtml(slowUrl);
  }
});

it("returns real Cmd+O focus to FigCraft after closing a unified tab while another document remains", async () => {
  const origin = `${window.location.protocol}//figcraft.artcraft.invalid`;
  const url = `${origin}/`;
  const messages: GuestMessage[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.channel === "test:guest") messages.push(event.data as GuestMessage);
  };
  const figcraftHtml = `<!doctype html><body><canvas id="figcraft_canvas" tabindex="0"></canvas><script>
    let docs = [
      { id: 1, name: "Untitled", dirty: false, active: false },
      { id: 2, name: "Opened.fig", dirty: false, active: true },
      { id: 3, name: "Slow.fig", dirty: false, active: false },
      { id: 4, name: "Dirty.fig", dirty: true, active: false },
    ];
    let focusCanvasOnWindowFocus = false;
    let pendingClose = null;
    window.addEventListener("focus", () => {
      if (focusCanvasOnWindowFocus && document.hasFocus()) {
        focusCanvasOnWindowFocus = false;
        document.getElementById("figcraft_canvas")?.focus();
      }
      parent.postMessage({ channel: "test:guest", tag: "figcraft", type: "focus" }, "*");
    });
    window.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "o") event.preventDefault();
      parent.postMessage(
        {
          channel: "test:guest",
          tag: "figcraft",
          type: "keydown",
          key: event.key,
          meta: event.metaKey,
          active: navigator.userActivation?.isActive === true,
        },
        "*",
      );
    });
    function finishClose(id) {
      const target = docs.find((d) => d.id === id);
      const declined = !!target?.dirty;
      if (!declined) {
        docs = docs.filter((d) => d.id !== id).map((d, index) => ({ ...d, active: index === 0 }));
      } else {
        docs = docs.map((d) => ({ ...d, active: d.id === id }));
      }
      if (document.hasFocus()) document.getElementById("figcraft_canvas")?.focus();
      else focusCanvasOnWindowFocus = true;
      parent.postMessage({ channel: "figcraft:tabs", documents: docs, declined }, "*");
      parent.postMessage({ channel: "test:guest", tag: "figcraft", type: "closed", id }, "*");
    }
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data === "release-close" && pendingClose !== null) {
        const id = pendingClose;
        pendingClose = null;
        finishClose(id);
        return;
      }
      if (data?.channel !== "figcraft:tabs") return;
      if (data.action === "sync") {
        parent.postMessage({ channel: "figcraft:tabs", documents: docs, syncId: data.syncId }, "*");
      } else if (data.action === "close") {
        if (data.id === 3 || data.id === 4) pendingClose = data.id;
        else finishClose(data.id);
      }
    });
    window.addEventListener("load", () => {
      parent.postMessage({ channel: "test:guest", tag: "figcraft", type: "ready" }, "*");
    });
  </script></body>`;
  await commands.routeCrossSiteHtml(`${url}?control`, figcraftHtml);
  window.addEventListener("message", onMessage);
  window.focus();

  function FigcraftTabStrip() {
    const tabs = useFigcraftTabs();
    return (
      <div>
        {tabs?.documents.map((doc) => (
          <button
            key={doc.id}
            type="button"
            data-close-doc={doc.id}
            onClick={() => tabs.send({ action: "close", id: doc.id })}
          >
            Close {doc.name}
          </button>
        ))}
      </div>
    );
  }

  try {
    requestGuestFrameFocus("figcraft");
    await using screen = await render(
      <div>
        <textarea data-testid="composer-editor" aria-label="Chat" />
        <FigcraftTabStrip />
        <div style={{ width: 200, height: 120, position: "relative" }}>
          <EditorFrame
            editorId="figcraft"
            name="FigCraft"
            url={url}
            unified
            appearance={undefined}
            visible
          />
        </div>
      </div>,
    );
    const composer = screen.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="composer-editor"]',
    )!;
    const frame = screen.container.querySelector("iframe")!;
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "ready")).toHaveLength(1));
    const closeOpened = await vi.waitFor(() => {
      const button = screen.container.querySelector<HTMLButtonElement>('[data-close-doc="2"]');
      expect(button).not.toBeNull();
      return button!;
    });
    // Closing the opened file's tab from the host tab strip removes its button and returns focus to FigCraft.
    await userEvent.click(closeOpened);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-close-doc="2"]')).toBeNull(),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(frame));
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "keydown" && m.key === "o")).toEqual([
        {
          channel: "test:guest",
          tag: "figcraft",
          type: "keydown",
          key: "o",
          meta: true,
          active: true,
        },
      ]),
    );

    // Reload App on unified FigCraft reconnects connectFigcraft on load without cancelling the wish.
    requestGuestFrameFocus(frame, { waitForLoad: true });
    reloadEditorFrame(frame);
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "ready")).toHaveLength(2));
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-close-doc="3"]')).not.toBeNull(),
    );
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "keydown" && m.key === "o")).toHaveLength(2),
    );

    // Slow saved close: moving to chat and typing "abc" while closing keeps "def" in chat afterwards.
    messages.length = 0;
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-close-doc="3"]')!,
    );
    await userEvent.click(composer);
    await userEvent.keyboard("abc");
    frame.contentWindow!.postMessage("release-close", "*");
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-close-doc="3"]')).toBeNull(),
    );
    await userEvent.keyboard("def");
    expect(composer.value).toBe("abcdef");

    // Slow unsaved (declined) close: moving to chat while closing also keeps focus in chat.
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-close-doc="4"]')!,
    );
    await userEvent.click(composer);
    await userEvent.keyboard("123");
    frame.contentWindow!.postMessage("release-close", "*");
    await vi.waitFor(() =>
      expect(messages.some((m) => m.type === "closed" && m.id === 4)).toBe(true),
    );
    await userEvent.keyboard("456");
    expect(composer.value).toBe("abcdef123456");
    expect(document.activeElement).toBe(composer);
    expect(messages.filter((m) => m.type === "keydown" || m.type === "focus")).toEqual([]);
  } finally {
    cancelGuestFrameFocus();
    window.removeEventListener("message", onMessage);
    await commands.unrouteCrossSiteHtml(`${url}?control`);
  }
});
