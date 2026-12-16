// @effect-diagnostics globalConsole:off cryptoRandomUUID:off globalTimers:off - The guest logs only a random wake-up token, never pane data.
export interface LivePaneSnapshot {
  readonly url: string;
  readonly title: string;
  readonly selection: string;
  readonly highlight: string;
  readonly liveState: string;
  readonly tabId?: string;
}

interface LiveViewGuest extends EventTarget {
  getURL(): string;
  executeJavaScript(script: string): Promise<unknown>;
}

function installLivePaneBridge(
  baseUrl: string,
  token: string,
  snapshotScreen: () => { screen: string },
  readSelection: () => string,
) {
  const base = new URL(baseUrl);
  const mount = base.pathname.replace(/\/$/, "");
  if (
    window !== window.top ||
    location.origin !== base.origin ||
    !(location.pathname === mount || location.pathname.startsWith(mount + "/"))
  )
    return;
  const host = window as Window & {
    __agentNativeLivePane?: {
      token: string;
      take: () => LivePaneSnapshot | undefined;
      dispose: () => void;
    };
  };
  host.__agentNativeLivePane?.dispose();
  let pending: ReturnType<typeof setTimeout> | undefined;
  let last = "";
  let value: LivePaneSnapshot | undefined;
  let pushed: Record<string, unknown> = {};
  let pushedUrl = location.href;
  const sample = () => {
    pending = undefined;
    if (pushedUrl !== location.href) {
      pushed = {};
      pushedUrl = location.href;
    }
    const tabId =
      sessionStorage.getItem("agent-native:browser-tab-id:" + mount) ??
      sessionStorage.getItem("agent-native:browser-tab-id");
    const highlight = document.activeElement?.matches('input[type="password"]')
      ? ""
      : (window.getSelection()?.toString().slice(0, 2000).trim() ?? "");
    // Highlighted text travels only through the removable composer chip.
    const state = Object.keys(pushed).length
      ? JSON.stringify(pushed, (key, value) =>
          highlight && key === "selection" ? undefined : value,
        )
      : "";
    const next = {
      url: location.href,
      title: document.title.slice(0, 200),
      highlight,
      selection: highlight
        ? ""
        : typeof pushed.selection === "string"
          ? pushed.selection.slice(0, 2000)
          : readSelection(),
      liveState: [state, snapshotScreen().screen].filter(Boolean).join("\n").slice(0, 6000),
      ...(tabId && /^[\w.-]{1,128}$/.test(tabId) ? { tabId } : {}),
    };
    const encoded = JSON.stringify(next);
    if (encoded === last) return;
    last = encoded;
    value = next;
    console.info(token);
  };
  const changed = () => {
    pending ??= setTimeout(sample, 75);
  };
  const accept = (data: unknown) => {
    if (
      typeof data !== "object" ||
      data === null ||
      !("type" in data) ||
      ![
        "agent-native:pane-context",
        "agent-native:view-context",
        "agent-native:screen-settled",
        "agent-native:route-changed",
        "agent-native:selection-changed",
        "agent-native:draft-changed",
      ].includes(String(data.type))
    )
      return;
    if ("url" in data && data.url !== location.href) return;
    const body =
      "screenSummary" in data ? data.screenSummary : "context" in data ? data.context : data;
    if (pushedUrl !== location.href) pushed = {};
    pushedUrl = location.href;
    if (typeof body === "string") pushed = { summary: body.slice(0, 3000) };
    else if (typeof body === "object" && body !== null) {
      const update: Record<string, unknown> = {};
      for (const key of [
        "route",
        "view",
        "title",
        "activeFilters",
        "selection",
        "visibleItems",
        "liveDraft",
      ]) {
        if (!Object.hasOwn(body, key)) continue;
        const field = (body as Record<string, unknown>)[key];
        try {
          const json = JSON.stringify(field);
          if (json !== undefined && json.length <= 3000) update[key] = field;
        } catch {}
      }
      pushed = { ...pushed, ...update };
    }
    changed();
  };
  const message = (event: MessageEvent) => {
    if (event.source === window && event.origin === base.origin) accept(event.data);
  };
  const settled = (event: Event) => {
    const detail = (event as CustomEvent<Record<string, unknown>>).detail;
    accept({ ...detail, type: "agent-native:screen-settled" });
  };
  const events = ["selectionchange", "input", "change", "click", "popstate", "hashchange"];
  for (const event of events) window.addEventListener(event, changed, true);
  window.addEventListener("message", message);
  window.addEventListener("agent-native:screen-settled", settled);
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-selected", "aria-current", "data-selected", "data-highlighted"],
  });
  host.__agentNativeLivePane = {
    token,
    take: () => value,
    dispose: () => {
      clearTimeout(pending);
      observer.disconnect();
      for (const event of events) window.removeEventListener(event, changed, true);
      window.removeEventListener("message", message);
      window.removeEventListener("agent-native:screen-settled", settled);
      delete host.__agentNativeLivePane;
    },
  };
  sample();
}

type LivePaneClearReason = "attach" | "detach" | "navigate";

export function attachLivePaneView(
  guest: LiveViewGuest,
  baseUrl: string,
  snapshotScreen: string,
  readSelection: string,
  receive: (view: LivePaneSnapshot) => void,
  clear: (reason: LivePaneClearReason) => void,
) {
  const base = new URL(baseUrl);
  const mount = base.pathname.replace(/\/$/, "");
  // Reads belong to one page, even when navigating back to the very same URL.
  type Page = { token: string; reading: boolean; queued: boolean };
  let page: Page | undefined;
  const invalidate = (reason: LivePaneClearReason) => {
    page = undefined;
    clear(reason);
  };
  const current = () => {
    try {
      const url = new URL(guest.getURL());
      return url.origin === base.origin &&
        (url.pathname === mount || url.pathname.startsWith(mount + "/"))
        ? url.href
        : undefined;
    } catch {
      return undefined;
    }
  };
  const ready = (reason: LivePaneClearReason) => {
    invalidate(reason);
    if (!current()) return;
    const token = "agent-native:live-pane:" + crypto.randomUUID();
    page = { token, reading: false, queued: false };
    void guest
      .executeJavaScript(
        "(" +
          installLivePaneBridge.toString() +
          ")(" +
          [JSON.stringify(baseUrl), JSON.stringify(token), snapshotScreen, readSelection].join(
            ",",
          ) +
          ")",
      )
      .catch(() => undefined);
  };
  const wake = async (source: Page) => {
    if (source.reading) {
      source.queued = true;
      return;
    }
    source.reading = true;
    try {
      do {
        source.queued = false;
        if (source !== page || !current()) return;
        const view = (await guest.executeJavaScript(
          "window.__agentNativeLivePane?.token === " +
            JSON.stringify(source.token) +
            " ? window.__agentNativeLivePane.take() : undefined",
        )) as LivePaneSnapshot | undefined;
        if (
          source !== page ||
          !view ||
          view.url !== current() ||
          typeof view.title !== "string" ||
          typeof view.selection !== "string" ||
          typeof view.highlight !== "string" ||
          typeof view.liveState !== "string"
        )
          continue;
        receive(view);
      } while (source.queued);
    } catch {
      // A document in flight loses its guest execution context.
    } finally {
      source.reading = false;
    }
  };
  const message = (event: Event) => {
    if (page && (event as Event & { message?: string }).message === page.token) void wake(page);
  };
  const starting = (event: Event) => {
    const { isMainFrame, isInPlace } = event as Event & {
      isMainFrame?: boolean;
      isInPlace?: boolean;
    };
    if (isMainFrame && !isInPlace) invalidate("navigate");
  };
  const inPage = (event: Event) => {
    if ((event as Event & { isMainFrame?: boolean }).isMainFrame !== false) ready("navigate");
  };
  // An aborted load may leave the old document in place without another dom-ready.
  const stopped = () => {
    if (!page) ready("navigate");
  };
  const domReady = () => ready("navigate");
  guest.addEventListener("did-start-navigation", starting);
  guest.addEventListener("did-navigate-in-page", inPage);
  guest.addEventListener("did-stop-loading", stopped);
  guest.addEventListener("dom-ready", domReady);
  guest.addEventListener("console-message", message);
  ready("attach");
  return () => {
    const previous = page?.token;
    invalidate("detach");
    guest.removeEventListener("did-start-navigation", starting);
    guest.removeEventListener("did-navigate-in-page", inPage);
    guest.removeEventListener("did-stop-loading", stopped);
    guest.removeEventListener("dom-ready", domReady);
    guest.removeEventListener("console-message", message);
    if (previous && current())
      void guest
        .executeJavaScript(
          "if (window.__agentNativeLivePane?.token === " +
            JSON.stringify(previous) +
            ") window.__agentNativeLivePane.dispose()",
        )
        .catch(() => undefined);
  };
}
