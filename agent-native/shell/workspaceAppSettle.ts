// @effect-diagnostics globalTimers:off -- Serialized DOM guest code has no Effect runtime.
import type { workspaceAppScreen } from "./workspaceAppScreen";

type TrackedGuest = Window & {
  __agentNativePaneRequests?: {
    pending: number;
    revision: number;
    receiptRevision: number;
    lastInputAt: number;
    screenAcks: Map<string, { detail: unknown; revision: number }>;
  };
};

// Serialized into the guest so cached route content cannot outrun its fresh read.
export function trackWorkspaceAppRequests(baseUrl: string) {
  const guest = window as TrackedGuest;
  if (guest.__agentNativePaneRequests) return;
  const requests = {
    pending: 0,
    revision: 0,
    receiptRevision: 0,
    lastInputAt: -Infinity,
    screenAcks: new Map<string, { detail: unknown; revision: number }>(),
  };
  const remember = (detail: unknown) => {
    if (
      typeof detail !== "object" ||
      detail === null ||
      !("writeId" in detail) ||
      typeof detail.writeId !== "string" ||
      !detail.writeId ||
      detail.writeId.length > 256
    )
      return;
    const { screenAcks } = requests;
    screenAcks.set(detail.writeId, { detail, revision: requests.receiptRevision });
    if (screenAcks.size > 16) screenAcks.delete(screenAcks.keys().next().value!);
  };
  window.addEventListener("agent-native:screen-settled", (event) => {
    if (event.target === window) remember((event as CustomEvent<unknown>).detail);
  });
  window.addEventListener("message", (event: MessageEvent) => {
    if (
      event.source === window &&
      event.origin === location.origin &&
      event.data?.type === "agent-native:screen-settled"
    )
      remember(event.data);
  });
  const changed = (event: Event) => {
    requests.revision++;
    if (event.type === "input") requests.lastInputAt = performance.now();
    // Tool completion wakes the guest to render this write. User edits and route changes
    // supersede a pending receipt instead.
    if (event.type !== "agent-native:tool-done") {
      requests.receiptRevision++;
      requests.screenAcks.clear();
    }
  };
  for (const event of [
    "input",
    "change",
    "click",
    "popstate",
    "hashchange",
    "agent-native:tool-done",
  ])
    window.addEventListener(event, changed, true);
  guest.__agentNativePaneRequests = requests;
  const originalFetch = window.fetch.bind(window);
  const base = new URL(baseUrl);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = (
      args[1]?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const path = url.pathname.slice(base.pathname.replace(/\/$/, "").length);
    // Action reads go out batched as one POST; polls and the app's own agent never finish a page.
    const read =
      method === "GET"
        ? !/^\/_agent-native\/(?:poll|events|agent-chat|agent-engine)(?:\/|$)/.test(path)
        : method === "POST" && path === "/_agent-native/actions/get-actions-batch";
    if (!read || url.origin !== base.origin || !url.pathname.startsWith(base.pathname))
      return originalFetch(...args);
    requests.pending++;
    window.dispatchEvent(new Event("agent-native:pane-request-state"));
    try {
      return await originalFetch(...args);
    } finally {
      requests.pending--;
      window.dispatchEvent(new Event("agent-native:pane-request-state"));
    }
  };
}

// Serialized into the guest; animation attributes must not delay a semantically ready page.
// Ready means the written fields match (or content changed when a previous key is given),
// no loading markers show, and the DOM stays quiet briefly; the deadline returns what is there.
// Typed text waits longer: search boxes debounce before their first request.
type ScreenProbe = () => Pick<
  ReturnType<typeof workspaceAppScreen>,
  "screen" | "contentKey" | "busy"
> &
  Partial<Pick<ReturnType<typeof workspaceAppScreen>, "writePending">>;
type SettleOptions = {
  readonly url?: string;
  readonly writeId?: string;
  readonly begin?: () => void;
  // Runs once if the first window lapses with the write rendered (not pending): a second
  // refetch plus `retryMs` more, because a slow read is not a stale pane.
  readonly retry?: () => void;
  readonly retryMs?: number;
};

export function waitForWorkspaceAppScreen(
  snapshot: ScreenProbe,
  previousContent?: string,
  timeoutMs?: number,
  quietMs?: number,
  confirmedWrite?: boolean,
): Promise<boolean>;
export function waitForWorkspaceAppScreen(
  snapshot: ScreenProbe,
  previousContent: string | undefined,
  timeoutMs: number,
  quietMs: number,
  confirmedWrite: boolean,
  options: SettleOptions,
): Promise<"ack" | "dom-settled" | "timeout">;
export function waitForWorkspaceAppScreen(
  snapshot: ScreenProbe,
  previousContent?: string,
  timeoutMs = 1200,
  quietMs = 150,
  confirmedWrite = false,
  options?: SettleOptions,
) {
  // Composer text is already rendered; only search fields need the debounce allowance.
  const quietDelay =
    quietMs >= 700 && document.activeElement?.matches('textarea,[contenteditable="true"]')
      ? 150
      : quietMs;
  return new Promise<boolean | "ack" | "dom-settled" | "timeout">((resolve, reject) => {
    let finished = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let readyContent: string | undefined;
    let waitForRequests = true;
    let waitForChange = previousContent !== undefined;
    const finish = (expired = false, acknowledged = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(quiet);
      clearTimeout(deadline);
      clearTimeout(requestDeadline);
      clearTimeout(changeDeadline);
      observer.disconnect();
      window.removeEventListener("agent-native:pane-request-state", ready);
      window.removeEventListener("agent-native:screen-settled", onScreenSettled);
      window.removeEventListener("message", onMessage);
      resolve(options ? (acknowledged ? "ack" : expired ? "timeout" : "dom-settled") : !expired);
    };
    const ready = () => {
      if (finished) return;
      const current = snapshot();
      const requests = (window as Window & { __agentNativePaneRequests?: { pending: number } })
        .__agentNativePaneRequests;
      const semanticContent = (value: string) =>
        value.replace(/^(?:\d+[smhd] ago|this minute)$/gm, "");
      const renderedWrite =
        confirmedWrite &&
        previousContent !== undefined &&
        (current.writePending === false ||
          (current.writePending === undefined &&
            semanticContent(current.contentKey) !== semanticContent(previousContent)));
      if (
        (waitForRequests && requests?.pending && !renderedWrite) ||
        current.writePending ||
        current.busy ||
        current.screen.length < 60 ||
        (waitForChange && current.writePending !== false && current.contentKey === previousContent)
      ) {
        clearTimeout(quiet);
        quiet = undefined;
        return;
      }
      if (quiet !== undefined && current.contentKey === readyContent) return;
      clearTimeout(quiet);
      readyContent = current.contentKey;
      quiet = setTimeout(finish, quietDelay);
    };
    const guest = window as TrackedGuest;
    const requests = guest.__agentNativePaneRequests;
    let receiptRevision = requests?.receiptRevision;
    const canonicalUrl = (value: string) => {
      const url = new URL(value, location.href);
      url.searchParams.delete("__an_embed_token");
      url.searchParams.sort();
      return url.href;
    };
    const expectedUrl = options ? canonicalUrl(options.url ?? window.location.href) : undefined;
    const ack = (value: unknown, revision = requests?.receiptRevision) => {
      const writeId = options?.writeId;
      if (
        !writeId ||
        !requests ||
        revision === undefined ||
        revision !== receiptRevision ||
        revision !== requests.receiptRevision ||
        typeof value !== "object" ||
        value === null ||
        !("writeId" in value) ||
        value.writeId !== writeId ||
        !("url" in value) ||
        typeof value.url !== "string"
      )
        return;
      try {
        const currentUrl = canonicalUrl(location.href);
        if (currentUrl !== expectedUrl || canonicalUrl(value.url) !== currentUrl) return;
      } catch {
        return;
      }
      requests.screenAcks.delete(writeId);
      finish(false, true);
    };
    const onScreenSettled = (event: Event) => {
      if (event.target === window) ack((event as CustomEvent<unknown>).detail);
    };
    const onMessage = (event: MessageEvent) => {
      if (
        event.source === window &&
        event.origin === location.origin &&
        event.data?.type === "agent-native:screen-settled"
      )
        ack(event.data);
    };
    const observer = new MutationObserver(ready);
    let retried = false;
    const lapse = () => {
      if (!finished && options?.retry && !retried && !snapshot().writePending) {
        retried = true;
        waitForRequests = true;
        waitForChange = previousContent !== undefined;
        try {
          options.retry();
        } catch {
          return finish(true);
        }
        deadline = setTimeout(lapse, options.retryMs ?? 1500);
        ready();
        return;
      }
      finish(true);
    };
    let deadline = setTimeout(lapse, timeoutMs);
    // A stuck read cannot monopolize a rendered pane's settle window.
    const requestDeadline = setTimeout(
      () => {
        waitForRequests = false;
        ready();
      },
      Math.min(800, Math.max(0, timeoutMs - quietDelay - 1)),
    );
    // Showing the view that is already up changes nothing; stop expecting a change.
    const changeDeadline = setTimeout(
      () => {
        waitForChange = false;
        ready();
      },
      Math.min(1000, timeoutMs),
    );
    window.addEventListener("agent-native:pane-request-state", ready);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "aria-busy",
        "data-initialized",
        "aria-hidden",
        "hidden",
        "aria-selected",
        "data-selected",
        "aria-label",
        "value",
        "selected",
      ],
    });
    if (options) {
      window.addEventListener("agent-native:screen-settled", onScreenSettled);
      window.addEventListener("message", onMessage);
      try {
        options.begin?.();
        // A synchronous in-document navigation is part of this request. Any later user
        // change supersedes its receipt, even if the location returns to the same URL.
        receiptRevision = requests?.receiptRevision;
        if (options.writeId) {
          const cached = requests?.screenAcks.get(options.writeId);
          if (cached) ack(cached.detail, cached.revision);
        }
      } catch (error) {
        reject(error);
        finish(true);
      }
    }
    ready();
  });
}
