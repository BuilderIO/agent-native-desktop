import type { WebContents } from "electron";

// Serialized into both guest preloads. Keep this self-contained. The pinned web
// client reserves a blank tab during the click, then either assigns location
// after consent or clicks an anchor in the reservation. Never create a window
// or expose a desktop bridge. The final URL still goes through the native guard.
export function installGuestLinks() {
  const open = window.open.bind(window);
  window.open = (url, target, features) => {
    if (url !== "" || target !== "_blank" || features !== undefined)
      return open(url, target, features);
    if (!navigator.userActivation.isActive || !document.hasFocus()) return null;
    let closed = false;
    function navigate(value: string) {
      if (closed) return;
      closed = true;
      const link = new URL(value);
      if (
        (link.protocol !== "https:" && link.protocol !== "http:") ||
        link.username ||
        link.password ||
        link.origin === location.origin
      )
        throw new Error("Invalid external link");
      open(link.href, "_blank", "noopener,noreferrer");
    }
    return {
      opener: null,
      get closed() {
        return closed;
      },
      close() {
        closed = true;
      },
      location: {
        set href(value: string) {
          navigate(value);
        },
      },
      document: {
        createElement(tag: string) {
          if (tag !== "a") throw new Error("Expected link");
          return {
            href: "",
            click() {
              navigate(this.href);
            },
          };
        },
        body: { append() {} },
      },
    } as unknown as Window;
  };
}

// Only this guest's focused main frame, immediately after local input. Never
// grant clipboard reads, background writes or permissions to other local tabs.
export function configureGuestWrites(contents: WebContents, origin: string, standalone = false) {
  let until = 0;
  contents.on("before-mouse-event", (_event, input) => {
    if (input.type === "mouseUp" && input.button === "left") until = performance.now() + 1000;
  });
  contents.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown" && (input.key === "Enter" || input.key === " "))
      until = performance.now() + 1000;
  });
  contents.on("blur", () => {
    until = 0;
  });
  contents.on("did-start-navigation", () => {
    until = 0;
  });
  function allowed(
    sender: WebContents | null,
    permission: string,
    details: { isMainFrame: boolean; requestingUrl?: string },
  ) {
    return (
      permission === "clipboard-sanitized-write" &&
      sender === contents &&
      details.isMainFrame &&
      performance.now() < until &&
      !contents.isDestroyed() &&
      contents.isFocused() &&
      URL.parse(contents.getURL())?.origin === origin &&
      !!details.requestingUrl &&
      URL.parse(details.requestingUrl)?.origin === origin
    );
  }
  contents.session.setPermissionCheckHandler(
    (sender, permission, requestingOrigin, details) =>
      (standalone && permission === "notifications") ||
      (URL.parse(requestingOrigin)?.origin === origin && allowed(sender, permission, details)),
  );
  contents.session.setPermissionRequestHandler((sender, permission, answer, details) => {
    if (standalone && permission === "notifications") return answer(true);
    const grant = allowed(sender, permission, details);
    if (grant) until = 0;
    answer(grant);
  });
}
