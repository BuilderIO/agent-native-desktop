import { INLINE_APP_THEME_MESSAGE } from "@t3tools/shared/inlineApp";
import { expect, it, vi } from "vite-plus/test";

import { setAppearanceMode, setTheme } from "../../hooks/useTheme";
import { act, render, stubGlobal } from "../../../test/render";
import { INLINE_APP_PREBUFFER_ROOT_MARGIN, InlineAppPreview } from "./InlineAppPreview";
import { MAX_CONCURRENT_INLINE_PREVIEW_LOADS } from "./inlinePreviewLoadQueue";

function useThemeForTest(mode: "light" | "dark"): Disposable {
  setAppearanceMode(mode);
  setTheme(mode);
  return {
    [Symbol.dispose]() {
      setAppearanceMode("light");
      setTheme("light");
    },
  };
}

/** A page that posts each height to its parent, as an app does when its content resizes. */
function pagePosting(...heights: ReadonlyArray<number>) {
  const posts = heights
    .map((height) => `parent.postMessage({type:"agent-native:inline-height",height:${height}},"*")`)
    .join(";");
  return `data:text/html,${encodeURIComponent(`<script>${posts}</script>`)}`;
}

it("loads the page as a card in an iframe in browser mode", async () => {
  await using screen = await render(
    <InlineAppPreview title="Calendar" src="https://calendar.example/event/1" />,
  );

  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute(
      "src",
      "https://calendar.example/event/1?embedded=1&inline=1&inlineCard=1&agentSidebar=closed&colorScheme=light",
    );
  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute("sandbox", "allow-same-origin allow-scripts allow-forms allow-popups");
});

it("opens at the card's height, then fits the height its own page reports", async () => {
  await using screen = await render(
    <InlineAppPreview title="Calendar" src="data:text/html,quiet" height={420} />,
  );
  const frame = screen.getByTitle("Calendar").element().parentElement!;
  expect(frame.style.height).toBe("420px");

  window.postMessage({ type: "agent-native:inline-height", height: 200 }, "*");
  await screen.rerender(
    <InlineAppPreview key="posting" title="Mail" src={pagePosting(250, 9_000)} height={420} />,
  );
  await expect
    .poll(() => screen.getByTitle("Mail").element().parentElement?.style.height)
    .toBe("720px");
  expect(frame.style.height).toBe("420px");
});

it("leaves data URLs untouched", async () => {
  await using screen = await render(
    <InlineAppPreview title="Preview" src="data:text/html,%3Ctitle%3EPreview%3C/title%3E" />,
  );

  await expect
    .element(screen.getByTitle("Preview"))
    .toHaveAttribute("src", "data:text/html,%3Ctitle%3EPreview%3C/title%3E");
});

it("uses the workspace app session partition in Electron", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using screen = await render(
      <InlineAppPreview
        title="Calendar"
        src="https://calendar.example/event/1"
        session={{
          status: "ready",
          partition: "persist:t3code-preview-agent-native-app-calendar-profile",
        }}
      />,
    );

    const webview = screen.container.querySelector("webview");
    expect(webview).not.toBeNull();
    expect(webview).toHaveAttribute(
      "partition",
      "persist:t3code-preview-agent-native-app-calendar-profile",
    );
    expect(webview).toHaveAttribute(
      "src",
      "https://calendar.example/event/1?embedded=1&inline=1&inlineCard=1&agentSidebar=closed&colorScheme=light",
    );
    expect(webview).toHaveAttribute(
      "webpreferences",
      "sandbox=yes,contextIsolation=yes,nodeIntegration=no",
    );
    expect(webview).toHaveAttribute("allowpopups", "true");

    const channel = "agent-native:inline-height";
    const report = Object.assign(new Event("ipc-message"), {
      channel,
      args: [{ type: channel, height: 240 }],
    });
    webview!.dispatchEvent(report);
    await expect.poll(() => webview!.parentElement?.style.height).toBe("240px");
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("holds the card's space while the desktop session loads, and says when it fails", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using loading = await render(
      <InlineAppPreview
        title="Calendar"
        src="https://calendar.example/event/1"
        session={{ status: "loading" }}
      />,
    );
    expect(loading.container.querySelector("webview, iframe")).toBeNull();
    expect(loading.container.querySelector("[data-slot=skeleton]")).not.toBeNull();

    await using failed = await render(
      <InlineAppPreview title="Mail" src="https://mail.example/" session={{ status: "failed" }} />,
    );
    expect(failed.container.querySelector("webview, iframe")).toBeNull();
    await expect.element(failed.getByRole("alert")).toBeVisible();
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("pre-buffers off-screen cards one viewport away using IntersectionObserver rootMargin", async () => {
  const observedOptions: Array<IntersectionObserverInit | undefined> = [];
  const NativeObserver = IntersectionObserver;
  using _observer = stubGlobal(
    "IntersectionObserver",
    class extends NativeObserver {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        observedOptions.push(options);
        super(callback, options);
      }
    },
  );

  await using screen = await render(
    <div data-testid="scroll-root" style={{ height: "400px", overflowY: "auto" }}>
      <div style={{ height: "1100px" }} />
      <InlineAppPreview title="Mail digest" src="https://mail.example/inbox" height={300} />
    </div>,
  );

  const scroller = screen.container.querySelector<HTMLDivElement>("[data-testid=scroll-root]")!;
  expect(observedOptions).toContainEqual(
    expect.objectContaining({
      root: scroller,
      rootMargin: INLINE_APP_PREBUFFER_ROOT_MARGIN,
    }),
  );
  expect(INLINE_APP_PREBUFFER_ROOT_MARGIN).toBe("100% 0px 100% 0px");
  // More than one viewport (400px) below the 400px scroll container: holds the calm skeleton without mounting.
  expect(screen.container.querySelector("iframe")).toBeNull();
  expect(screen.container.querySelector("[data-slot=skeleton]")).not.toBeNull();

  // Scroll to 350px so the card sits at 750px (350px below the 400px viewport — still off-screen,
  // but within one full viewport away): pre-buffer triggers before it scrolls into view.
  scroller.scrollTop = 350;
  await expect.poll(() => screen.container.querySelector("iframe")).not.toBeNull();
});

it("keeps one steady skeleton across session loading and webview boot until content is ready", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using screen = await render(
      <InlineAppPreview
        title="Calendar"
        src="https://calendar.example/event/steady"
        session={{ status: "loading" }}
      />,
    );

    const initialSkeleton = screen.container.querySelector("[data-slot=skeleton]");
    expect(initialSkeleton).not.toBeNull();
    expect(screen.container.querySelector("webview")).toBeNull();

    // Session resolves: webview mounts hidden behind the exact same skeleton node (no flicker/thrash).
    await screen.rerender(
      <InlineAppPreview
        title="Calendar"
        src="https://calendar.example/event/steady"
        session={{
          status: "ready",
          partition: "persist:t3code-preview-agent-native-app-calendar-profile",
        }}
      />,
    );

    const webview = screen.container.querySelector("webview");
    expect(webview).not.toBeNull();
    expect(webview?.className).toContain("opacity-0");
    expect(screen.container.querySelector("[data-slot=skeleton]")).toBe(initialSkeleton);
    expect(screen.container.querySelectorAll("[data-slot=skeleton]")).toHaveLength(1);

    // Embedded app reports its measured height -> reveals smoothly and clears the single skeleton.
    const channel = "agent-native:inline-height";
    await act(() => {
      webview!.dispatchEvent(
        Object.assign(new Event("ipc-message"), {
          channel,
          args: [{ type: channel, height: 280 }],
        }),
      );
    });

    await expect.poll(() => screen.container.querySelector("[data-slot=skeleton]")).toBeNull();
    expect(webview?.className).toContain("opacity-100");
    expect(webview?.parentElement?.style.height).toBe("280px");
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("bounds concurrent inline preview webview boots and drains queued cards as others reveal", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  const session = {
    status: "ready" as const,
    partition: "persist:t3code-preview-agent-native-app-mail-profile",
  };
  const total = MAX_CONCURRENT_INLINE_PREVIEW_LOADS + 1;
  try {
    await using screen = await render(
      <div>
        {Array.from({ length: total }, (_, index) => (
          <InlineAppPreview
            key={index}
            title={`Mail ${index}`}
            src={`https://mail.example/thread/${index}`}
            height={160}
            session={session}
          />
        ))}
      </div>,
    );

    expect(screen.container.querySelectorAll("webview")).toHaveLength(
      MAX_CONCURRENT_INLINE_PREVIEW_LOADS,
    );

    // Reveal the first webview so the queued 4th card acquires its load slot.
    const firstWebview = screen.container.querySelector("webview")!;
    const channel = "agent-native:inline-height";
    await act(() => {
      firstWebview.dispatchEvent(
        Object.assign(new Event("ipc-message"), {
          channel,
          args: [{ type: channel, height: 220 }],
        }),
      );
    });

    await expect.poll(() => screen.container.querySelectorAll("webview").length).toBe(total);
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
    vi.restoreAllMocks();
  }
});

it("seeds dark colorScheme on initial webview mount and pushes live theme updates without reloading", async () => {
  using _theme = useThemeForTest("dark");
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using screen = await render(
      <InlineAppPreview
        title="Calendar"
        src="https://labs.agent-native.com/calendar-2/?date=2026-12-07"
        session={{
          status: "ready",
          partition: "persist:t3code-preview-agent-native-app-labs-session",
        }}
      />,
    );

    const webview = screen.container.querySelector("webview") as
      | (HTMLElement & { send?: ReturnType<typeof vi.fn> })
      | null;
    expect(webview).not.toBeNull();
    const initialSrc =
      "https://labs.agent-native.com/calendar-2/?date=2026-12-07&embedded=1&inline=1&inlineCard=1&agentSidebar=closed&colorScheme=dark";
    expect(webview).toHaveAttribute("src", initialSrc);
    expect(webview).toHaveAttribute(
      "partition",
      "persist:t3code-preview-agent-native-app-labs-session",
    );

    const send = vi.fn();
    webview!.send = send;

    await act(() => {
      webview!.dispatchEvent(new Event("dom-ready"));
    });
    expect(send).toHaveBeenCalledWith(INLINE_APP_THEME_MESSAGE, {
      type: INLINE_APP_THEME_MESSAGE,
      theme: "dark",
      isDark: true,
    });

    await act(() => {
      setAppearanceMode("light");
      setTheme("light");
    });

    // Same webview DOM node and unchanged src: zero reload/remount on live theme toggle.
    expect(screen.container.querySelector("webview")).toBe(webview);
    expect(webview).toHaveAttribute("src", initialSrc);
    expect(send).toHaveBeenLastCalledWith(INLINE_APP_THEME_MESSAGE, {
      type: INLINE_APP_THEME_MESSAGE,
      theme: "light",
      isDark: false,
    });

    await act(() => {
      setAppearanceMode("dark");
      setTheme("dark");
    });

    expect(screen.container.querySelector("webview")).toBe(webview);
    expect(webview).toHaveAttribute("src", initialSrc);
    expect(send).toHaveBeenLastCalledWith(INLINE_APP_THEME_MESSAGE, {
      type: INLINE_APP_THEME_MESSAGE,
      theme: "dark",
      isDark: true,
    });
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("pushes live theme updates to iframe previews with their exact origin without remounting", async () => {
  using _theme = useThemeForTest("dark");
  await using screen = await render(
    <InlineAppPreview title="Calendar" src="https://calendar.example/event/live" />,
  );

  const iframe = screen.getByTitle("Calendar").element() as HTMLIFrameElement;
  const initialSrc =
    "https://calendar.example/event/live?embedded=1&inline=1&inlineCard=1&agentSidebar=closed&colorScheme=dark";
  expect(iframe).toHaveAttribute("src", initialSrc);

  const postMessage = vi.fn();
  Object.defineProperty(iframe, "contentWindow", {
    configurable: true,
    value: { postMessage },
  });

  await act(() => {
    iframe.dispatchEvent(new Event("load"));
  });
  expect(postMessage).toHaveBeenCalledWith(
    {
      type: INLINE_APP_THEME_MESSAGE,
      theme: "dark",
      isDark: true,
    },
    "https://calendar.example",
  );

  await act(() => {
    setAppearanceMode("light");
    setTheme("light");
  });

  expect(screen.getByTitle("Calendar").element()).toBe(iframe);
  expect(iframe).toHaveAttribute("src", initialSrc);
  expect(postMessage).toHaveBeenLastCalledWith(
    {
      type: INLINE_APP_THEME_MESSAGE,
      theme: "light",
      isDark: false,
    },
    "https://calendar.example",
  );
});
