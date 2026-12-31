import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

type Theme = "light" | "dark";
type Editor = {
  uiInspect(): Promise<{
    ui: { theme?: string; brightness?: string; dark?: boolean; systemTheme?: boolean };
  }>;
  request(
    command: "ui.prefs" | "ui.state" | "ui.set",
    args: object,
  ): Promise<{ theme?: string; theme_preference?: string }>;
  command(command: "view.appearance", params: string): Promise<string>;
  execute(command: string, args: object): Promise<unknown>;
};

// Serialized into the offline guest. Its only input is the shell's current appearance.
function installTheme(origin: string, id: string) {
  if (window.parent === window) return;
  const globals = window as unknown as Record<string, Editor | undefined>;
  const preference = "agent-native:editor-appearance:v1";
  const modes =
    id === "lightcraft"
      ? ["light", "dark", "auto"]
      : id === "pdfcraft"
        ? ["light", "dark", "system"]
        : ["light", "dark", "system", "auto", "mediumLight", "mediumDark"];
  const prefsKey = "appearance.appearanceMode";

  async function pdfTheme(api: Editor, mode?: string) {
    const response = mode
      ? api.request("ui.set", { key: "theme", value: mode })
      : api.request("ui.state", {});
    // PdfCraft drains requests on repaint, after choosing that frame's colors.
    // Wake its idle canvas to process the request and again to draw a change.
    const repaint = () => window.dispatchEvent(new Event("pageshow"));
    repaint();
    const result = await response;
    if (mode) repaint();
    return result;
  }

  async function original(api: Editor) {
    if (id === "figcraft") return "system";
    if (id === "pdfcraft") return (await pdfTheme(api)).theme_preference?.toLowerCase();
    if (id === "lightcraft") {
      // LightCraft 0.22 has no getter. Queue the full Auto → Light → Dark cycle
      // together. It drains the queue before drawing or saving the next frame.
      const step = () => api.command("view.appearance", "{}");
      const [, , current] = await Promise.all([step(), step(), step()]);
      return (JSON.parse(current) as { mode?: string } | null)?.mode;
    }
    if (id === "filmcraft" || id === "effectcraft")
      return api.execute("prefs.get", { key: prefsKey });
    if (id === "solidcraft") return (await api.request("ui.prefs", {})).theme;
    const { ui } = await api.uiInspect();
    if (id === "gridcraft") return ui.systemTheme ? "system" : ui.dark ? "dark" : "light";
    if (id === "vectorcraft" || id === "deckcraft") {
      return modes.find((mode) => mode.toLowerCase() === ui.brightness?.toLowerCase());
    }
    return ui.theme;
  }

  function apply(api: Editor, mode: string) {
    switch (id) {
      case "pdfcraft":
        return pdfTheme(api, mode);
      case "lightcraft":
        return api.command("view.appearance", JSON.stringify({ mode }));
      case "figcraft":
        return api.execute(
          mode === "light"
            ? "view.themeLight"
            : mode === "dark"
              ? "view.themeDark"
              : "view.themeSystem",
          {},
        );
      case "wordcraft":
        return api.execute("ui.theme", { value: mode });
      case "soundcraft":
        return api.execute("ui.theme", { mode });
      case "cadcraft":
        return api.execute("ui.theme", { theme: mode });
      case "gridcraft":
        return api.execute("view.theme", { mode });
      case "vectorcraft":
        return api.execute("window.brightness", { brightness: mode });
      case "deckcraft":
        return api.execute("view.dark", { on: mode === "dark" });
      case "filmcraft":
      case "effectcraft":
        return api.execute("prefs.set", { key: prefsKey, value: mode });
      case "solidcraft":
        return api.request("ui.prefs", { theme: mode });
    }
  }

  let requested: Theme | null | undefined;
  let applied: Theme | null | undefined;
  let visible = false;
  let busy = false;
  let retries = 0;
  let timer: number | undefined;

  function retry() {
    // The WASM entry point can appear before the engine accepts its first command.
    if (visible && retries < 18) {
      retries += 1;
      timer = window.setTimeout(sync, Math.min(1200, 60 * 2 ** retries));
    }
  }

  async function sync() {
    window.clearTimeout(timer);
    const target = requested;
    if (busy || !visible || target === undefined || target === applied) return;
    const api = globals[id];
    const method = id === "lightcraft" ? "command" : id === "pdfcraft" ? "request" : "execute";
    if (!api?.[method] || document.getElementById(id + "_loading")) {
      retry();
      return;
    }
    busy = true;
    try {
      // Native setters can persist. Keep the user's choice across a restart, scoped
      // to this editor's isolated origin, until the override is explicitly released.
      let saved = localStorage.getItem(preference);
      if (target !== null && saved === null) {
        const previous = await original(api);
        if (
          !visible ||
          requested !== target ||
          typeof previous !== "string" ||
          !modes.includes(previous)
        )
          return;
        localStorage.setItem(preference, previous);
        saved = previous;
      }
      if (saved !== null && modes.includes(saved)) {
        await apply(api, target ?? saved);
        if (target === null) localStorage.removeItem(preference);
      }
      applied = target;
    } catch {
      if (target === requested) retry();
    } finally {
      busy = false;
      if (target !== requested) void sync();
    }
  }
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.channel !== "artcraft:appearance"
    )
      return;
    const { theme } = event.data;
    if (theme !== "light" && theme !== "dark" && theme !== null) return;
    requested = theme;
    retries = 0;
    void sync();
  });
  new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting;
    retries = 0;
    void sync();
  }).observe(document.documentElement);
}

/** Entry page identity only. A cached archive may predate the current release. */
export function catalogEntry(url: URL, origin: string) {
  const id = /^([a-z0-9-]+)\.artcraft\.invalid$/.exec(url.host)?.[1];
  const release = artcraftCatalog.find((item) => item.id === id)?.web;
  if (
    !id ||
    !release ||
    url.protocol !== new URL(origin).protocol ||
    (url.pathname !== "/" && url.pathname !== "/index.html")
  )
    return undefined;
  return { id, release };
}

/** The catalog editor a pinned offline frame belongs to; nothing for any other page. */
export function catalogFrame(url: URL, app: { version: string; sha256: string }, origin: string) {
  const entry = catalogEntry(url, origin);
  if (!entry) return undefined;
  const { id, release } = entry;
  if (release.version !== app.version || release.sha256 !== app.sha256) return undefined;
  return { id, matchTheme: release.matchTheme === true };
}

/** The same, but only for a frame an agent or the app's theme may control. */
export function catalogEditor(...frame: Parameters<typeof catalogFrame>) {
  return frame[0].searchParams.has("control") ? catalogFrame(...frame) : undefined;
}

export function editorThemeScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const editor = catalogEditor(url, app, origin);
  if (!editor?.matchTheme) return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installTheme.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
