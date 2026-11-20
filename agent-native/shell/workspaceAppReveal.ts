// @effect-diagnostics globalTimers:off -- Serialized guest search observes the app UI.
// @effect-diagnostics globalFetch:off -- Serialized guest navigation uses the app's own session.
// Serialized into the guest; reveal the app's selected object without moving keyboard focus.
export function revealWorkspaceAppObject() {
  const url = new URL(location.href);
  const id = url.searchParams.get("eventId") ?? url.searchParams.get("card");
  const candidates = document.querySelectorAll<HTMLElement>(
    "[data-event-id], [data-card-id], [aria-selected='true'], [data-selected='true']",
  );
  const target = [...candidates].find((node) =>
    id
      ? node.dataset.eventId === id || node.dataset.cardId === id
      : node.matches('[aria-selected="true"], [data-selected="true"]'),
  );
  target?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}

// Serialized into the guest; the app's own navigation opens and fills its search surface.
export async function searchWorkspaceAppContent(query: string, baseUrl: string): Promise<boolean> {
  try {
    const base = new URL(baseUrl);
    const mount = base.pathname.replace(/\/$/, "");
    if (
      location.origin !== base.origin ||
      !(location.pathname === mount || location.pathname.startsWith(`${mount}/`))
    )
      return false;
    if (/\/(?:analytics-2|decks-2|social)$/.test(mount)) {
      const visible = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          !element.closest('[hidden],[aria-hidden="true"],[inert]')
        );
      };
      const field = () =>
        [...document.querySelectorAll<HTMLInputElement>("input")].find(
          (element) =>
            visible(element) &&
            /search/i.test(`${element.placeholder} ${element.getAttribute("aria-label") ?? ""}`),
        );
      let input = field();
      if (!input) {
        const social = mount.endsWith("/social");
        const button = [...document.querySelectorAll<HTMLElement>('button,[role="button"]')].find(
          (element) =>
            visible(element) &&
            (social ? /^draft filters$/i : /^search$/i).test(
              (element.getAttribute("aria-label") ?? element.innerText).trim(),
            ),
        );
        if (!button) return false;
        button.click();
        input = await new Promise<HTMLInputElement | undefined>((resolve) => {
          let selectedSearch = false;
          const finish = () => {
            clearTimeout(timer);
            observer.disconnect();
            resolve(field());
          };
          const check = () => {
            if (social && !selectedSearch) {
              const search = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
                (element) => visible(element) && /^search drafts$/i.test(element.innerText.trim()),
              );
              if (search) {
                selectedSearch = true;
                search.click();
              }
            }
            if (field()) finish();
          };
          const observer = new MutationObserver(check);
          const timer = setTimeout(finish, 1500);
          observer.observe(document.documentElement, { childList: true, subtree: true });
          check();
        });
      }
      if (!input) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
      input.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: query }),
      );
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    const tabId =
      sessionStorage.getItem(`agent-native:browser-tab-id:${mount}`) ??
      sessionStorage.getItem("agent-native:browser-tab-id");
    if (!tabId) return false;
    const response = await fetch(`${mount}/_agent-native/webmcp/actions/navigate`, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "X-Agent-Native-Browser-Tab": tabId,
        "X-Request-Source": tabId,
      },
      body: JSON.stringify({ view: "search", query }),
      signal: AbortSignal.timeout(1500),
    });
    void response.arrayBuffer().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

export function workspaceAppObjectUrl(
  current: string,
  app: string,
  revealId?: string,
  removedId?: string,
): string {
  const url = new URL(current);
  if (app !== "calendar") return current;
  if (removedId && url.searchParams.get("eventId") === removedId)
    url.searchParams.delete("eventId");
  else if (revealId) url.searchParams.set("eventId", revealId);
  return url.href;
}
