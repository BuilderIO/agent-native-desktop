import { reloadEditorFrame } from "@agent-native/shell/unsavedEditors";
import { settleTabMods } from "./library";
import { refreshPhotoCraft } from "./editorDirty";
import { framePaintScript } from "@t3tools/shared/framePaint";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EditorFrame } from "./FigcraftTabs";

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
  const editor = (visible: boolean) => (
    <EditorFrame
      editorId="photocraft"
      name="PhotoCraft"
      url={url}
      unified={false}
      appearance={undefined}
      visible={visible}
      pending={pending}
    />
  );
  try {
    vi.mocked(settleTabMods).mockClear();
    await using screen = await render(editor(false));
    const frame = screen.container.querySelector("iframe")!;
    await vi.waitFor(() => expect(shown.some((paint) => paint.url === url)).toBe(true));
    const old = frame.contentDocument!;
    expect(frame.dataset.unsavedChanges).toBeUndefined();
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

it("focuses the guest window after initial load and in-place reload without stealing composer focus", async () => {
  const url = location.origin + "/__editor-reload__/";
  await using screen = await render(
    <>
      <div data-testid="composer-editor" tabIndex={0} />
      <EditorFrame
        editorId="deckcraft"
        name="DeckCraft"
        url={url}
        unified={false}
        appearance="dark"
        visible
      />
    </>,
  );
  const frame = screen.container.querySelector("iframe")!;
  const composer = screen.container.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
  const focused: number[] = [];
  let loads = 0;
  frame.addEventListener("load", () => {
    const loadNumber = ++loads;
    const guestWindow = frame.contentWindow!;
    const originalFocus = guestWindow.focus.bind(guestWindow);
    guestWindow.focus = () => {
      focused.push(loadNumber);
      originalFocus();
    };
  });
  await vi.waitFor(() => expect(focused).toEqual([1]));
  expect(document.activeElement).toBe(frame);
  frame.contentWindow!.location.replace(frame.src);
  await vi.waitFor(() => expect(focused).toEqual([1, 2]));
  expect(document.activeElement).toBe(frame);
  composer.focus();
  frame.contentWindow!.location.replace(frame.src);
  await vi.waitFor(() => expect(loads).toBe(3));
  expect(document.activeElement).toBe(composer);
  expect(focused).toEqual([1, 2]);
});
