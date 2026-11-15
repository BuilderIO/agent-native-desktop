// @effect-diagnostics globalTimers:off -- Serialized DOM guest code has no Effect runtime.
import type { workspaceAppScreen } from "./workspaceAppScreen";

// Serialized into the guest so cached route content cannot outrun its fresh read.
export function trackWorkspaceAppRequests(baseUrl: string) {
  const guest = window as Window & { __agentNativePaneRequests?: { pending: number } };
  if (guest.__agentNativePaneRequests) return;
  const requests = { pending: 0 };
  guest.__agentNativePaneRequests = requests;
  const originalFetch = window.fetch.bind(window);
  const base = new URL(baseUrl);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = (
      args[1]?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (method !== "GET" || url.origin !== base.origin || !url.pathname.startsWith(base.pathname))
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
export function waitForWorkspaceAppScreen(
  snapshot: () => ReturnType<typeof workspaceAppScreen>,
  previousContent?: string,
  timeoutMs = 2500,
) {
  return new Promise<void>((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let readyContent: string | undefined;
    let waitForRequests = true;
    const finish = () => {
      clearTimeout(quiet);
      clearTimeout(deadline);
      clearTimeout(requestDeadline);
      observer.disconnect();
      window.removeEventListener("agent-native:pane-request-state", ready);
      resolve();
    };
    const ready = () => {
      const current = snapshot();
      const requests = (window as Window & { __agentNativePaneRequests?: { pending: number } })
        .__agentNativePaneRequests;
      if (
        (waitForRequests && requests?.pending) ||
        current.busy ||
        current.screen.length < 60 ||
        (previousContent !== undefined && current.contentKey === previousContent)
      ) {
        clearTimeout(quiet);
        quiet = undefined;
        return;
      }
      if (quiet !== undefined && current.contentKey === readyContent) return;
      clearTimeout(quiet);
      readyContent = current.contentKey;
      quiet = setTimeout(finish, 80);
    };
    const observer = new MutationObserver(ready);
    const deadline = setTimeout(finish, timeoutMs);
    // Polling and streaming reads cannot monopolize a rendered pane's settle window.
    const requestDeadline = setTimeout(
      () => {
        waitForRequests = false;
        ready();
      },
      Math.min(500, timeoutMs),
    );
    window.addEventListener("agent-native:pane-request-state", ready);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "hidden", "aria-selected", "data-selected"],
    });
    ready();
  });
}
