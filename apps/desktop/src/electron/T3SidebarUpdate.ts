// The release client runs in its own origin. Use its sidebar footer, button tokens and
// update glyphs without exposing host APIs or replacing the desktop updater.
export const updateT3Flag = "--launcher-update-t3";

// Serialized into an isolated world in the embedded and installed guests.
export function sidebarUpdate(available: boolean) {
  return new Promise<boolean>((resolve) => {
    const row = document.createElement("li");
    row.className = "ml-auto flex min-w-8 flex-1";
    const button = document.createElement("button");
    button.type = "button";
    button.title = available ? "T3 update available" : "Check for T3 updates";
    button.setAttribute("aria-label", button.title);
    button.className =
      "ml-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-full outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset " +
      (available
        ? "bg-sidebar-control-surface text-sidebar-foreground"
        : "text-(--sidebar-icon-color)");
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", "16");
    icon.setAttribute("height", "16");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute(
      "d",
      available
        ? "M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"
        : "M3 12a9 9 0 0 1 15-6l3 3m0-6v6h-6m6 3a9 9 0 0 1-15 6l-3-3m0 6v-6h6",
    );
    icon.append(path);
    button.append(icon);
    row.append(button);
    const mount = () => {
      if (row.isConnected) return;
      document.querySelector('[data-sidebar="footer"] [data-sidebar="menu"]')?.append(row);
    };
    const observer = new MutationObserver(mount);
    const close = () => finish(false);
    function finish(clicked: boolean) {
      observer.disconnect();
      window.removeEventListener("pagehide", close);
      row.remove();
      resolve(clicked);
    }
    button.addEventListener("click", (event) => {
      if (event.isTrusted && document.hasFocus()) finish(true);
    });
    window.addEventListener("pagehide", close);
    observer.observe(document.body, { childList: true, subtree: true });
    mount();
  });
}

// Only the result of a trusted click crosses the world boundary. The guest
// cannot specify an app, a revision, a URL, a command or an approval.
export function bindSidebarUpdate(
  contents: Electron.WebContents,
  origin: string,
  script: string,
  request: () => Promise<void>,
) {
  let generation = 0;
  contents.on("did-finish-load", () => {
    const current = ++generation;
    const active = () =>
      generation === current &&
      !contents.isDestroyed() &&
      contents.getURL().startsWith(origin + "/");
    async function listen() {
      while (active()) {
        const clicked = await contents.executeJavaScriptInIsolatedWorld(1002, [{ code: script }]);
        if (clicked !== true || !active()) return;
        await request();
      }
    }
    // Closing or navigating a guest can destroy its isolated world.
    void listen().catch(() => {});
  });
}

export function sidebarUpdateScript(available: boolean) {
  return `(${sidebarUpdate.toString()})(${available})`;
}

export function standaloneUpdateScript(launcher: string) {
  return `(contents, origin) => (${bindSidebarUpdate.toString()})(contents, origin, ${JSON.stringify(sidebarUpdateScript(false))}, () => new Promise((resolve) => {
    require("node:child_process").execFile("/usr/bin/open", ["-n", ${JSON.stringify(launcher)}, "--args", ${JSON.stringify(updateT3Flag)}], (error) => {
      if (error) require("electron").dialog.showErrorBox("T3", "Open Agent-Native to check for T3 updates.");
      resolve();
    });
  }))`;
}
