// @effect-diagnostics globalTimers:off -- Serialized DOM guest code has no Effect runtime.
import type { workspaceAppScreen } from "./workspaceAppScreen";

// Serialized into the guest so cached route content cannot outrun its fresh read.
export function trackWorkspaceAppRequests(baseUrl: string) {
  const guest = window as Window & {
    __agentNativePaneRequests?: {
      pending: number;
      revision: number;
      lastInputAt: number;
    };
  };
  if (guest.__agentNativePaneRequests) return;
  const requests = { pending: 0, revision: 0, lastInputAt: -Infinity };
  const changed = (event: Event) => {
    requests.revision++;
    if (event.type === "input") requests.lastInputAt = performance.now();
  };
  for (const event of ["input", "change", "popstate", "agent-native:tool-done"])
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
export function waitForWorkspaceAppScreen(
  snapshot: () => Pick<ReturnType<typeof workspaceAppScreen>, "screen" | "contentKey" | "busy"> &
    Partial<Pick<ReturnType<typeof workspaceAppScreen>, "writePending">>,
  previousContent?: string,
  timeoutMs = 2500,
  quietMs = 150,
  confirmedWrite = false,
) {
  // Composer text is already rendered; only search fields need the debounce allowance.
  const quietDelay =
    quietMs >= 700 && document.activeElement?.matches('textarea,[contenteditable="true"]')
      ? 150
      : quietMs;
  return new Promise<boolean>((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let readyContent: string | undefined;
    let waitForRequests = true;
    let waitForChange = previousContent !== undefined;
    const finish = (expired = false) => {
      clearTimeout(quiet);
      clearTimeout(deadline);
      clearTimeout(requestDeadline);
      clearTimeout(changeDeadline);
      observer.disconnect();
      window.removeEventListener("agent-native:pane-request-state", ready);
      resolve(!expired);
    };
    const ready = () => {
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
    const observer = new MutationObserver(ready);
    const deadline = setTimeout(() => finish(true), timeoutMs);
    // A stuck read cannot monopolize a rendered pane's settle window.
    const requestDeadline = setTimeout(
      () => {
        waitForRequests = false;
        ready();
      },
      Math.min(1500, timeoutMs),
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
    ready();
  });
}
