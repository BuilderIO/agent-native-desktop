export type GuestAppearance = "light" | "dark";
export type GuestThemeChoice = GuestAppearance | "system";

export const GUEST_THEME_MESSAGE = "agent-native-desktop:theme:";

// Serialized into the guest; keep this function independent of the host's module scope.
export function updateGuestTheme(appearance: GuestAppearance, messagePrefix: string): void {
  const guestWindow = window as Window & {
    __agentNativeDesktopThemeSync?: (next: GuestAppearance) => void;
  };
  if (guestWindow.__agentNativeDesktopThemeSync) {
    guestWindow.__agentNativeDesktopThemeSync(appearance);
    return;
  }
  let applying = false;
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    setItem.call(this, key, value);
    if (
      this === window.localStorage &&
      window.navigator.userActivation.isActive &&
      !applying &&
      (key === "theme" || key.endsWith(":theme")) &&
      (value === "light" || value === "dark" || value === "system")
    ) {
      console.info(messagePrefix + value);
    }
  };
  const apply = (next: GuestAppearance) => {
    applying = true;
    try {
      window.dispatchEvent(
        new CustomEvent("agent-native:theme-change", {
          detail: { type: "agent-native-theme-update", theme: next },
        }),
      );
    } finally {
      applying = false;
    }
  };
  guestWindow.__agentNativeDesktopThemeSync = apply;
  apply(appearance);
}

type ThemeGuest = HTMLElement & {
  executeJavaScript?: (code: string) => Promise<unknown>;
};

export function createGuestThemeSync(host: Document, onChoice: (choice: GuestThemeChoice) => void) {
  let appearance: GuestAppearance = "light";
  const guests = new WeakMap<ThemeGuest, EventListener>();
  let disposed = false;
  const apply = (guest: ThemeGuest) => {
    try {
      void guest
        .executeJavaScript?.(
          `(${updateGuestTheme.toString()})(${JSON.stringify(appearance)},${JSON.stringify(GUEST_THEME_MESSAGE)})`,
        )
        .catch(() => {});
    } catch {
      // A newly attached webview cannot execute scripts until dom-ready retries it.
    }
  };
  const attach = (guest: ThemeGuest) => {
    if (!guest.closest("[data-workspace-app]")) return;
    if (!guests.has(guest)) {
      const onMessage: EventListener = (event) => {
        if (disposed || !guest.isConnected) return;
        const message = (event as Event & { message?: string }).message;
        if (!message?.startsWith(GUEST_THEME_MESSAGE)) return;
        const choice = message.slice(GUEST_THEME_MESSAGE.length);
        if (choice === "light" || choice === "dark" || choice === "system") onChoice(choice);
      };
      guest.addEventListener("console-message", onMessage);
      guests.set(guest, onMessage);
    }
    apply(guest);
  };
  const onReady = (event: Event) => {
    if (event.target instanceof HTMLElement && event.target.tagName === "WEBVIEW") {
      attach(event.target);
    }
  };
  // A workspace can mount its appearance provider after the first DOM event.
  host.addEventListener("dom-ready", onReady, true);
  host.addEventListener("did-stop-loading", onReady, true);
  return {
    sync(next: GuestAppearance) {
      appearance = next;
      for (const guest of host.querySelectorAll<ThemeGuest>("[data-workspace-app] webview")) {
        attach(guest);
      }
    },
    dispose() {
      disposed = true;
      host.removeEventListener("dom-ready", onReady, true);
      host.removeEventListener("did-stop-loading", onReady, true);
      for (const guest of host.querySelectorAll<ThemeGuest>("[data-workspace-app] webview")) {
        const listener = guests.get(guest);
        if (listener) guest.removeEventListener("console-message", listener);
      }
    },
  };
}
