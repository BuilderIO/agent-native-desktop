type DocumentTab = {
  id: number;
  index: number;
  name: string;
  dirty: boolean;
  active: boolean;
};
type Figcraft = {
  execute(command: "doc.list", params: object): Promise<DocumentTab[]>;
  execute(
    command: "file.new" | "file.duplicate" | "file.close" | "doc.switch",
    params: { index?: number; name?: string },
  ): Promise<unknown>;
  uiInspect(): Promise<{
    home: boolean;
    presenting: boolean;
    viewOnly: unknown;
    presentTabs: unknown[];
  }>;
};

// This function runs entirely inside the sandboxed editor. Keep it free of module references.
function installTabs(origin: string) {
  if (window === window.parent) return;
  const channel = "figcraft:tabs";
  let enabled = false;
  let visible = true;
  let pending = Promise.resolve();
  let timer: number | undefined;
  let last = "";

  function publish(documents: Omit<DocumentTab, "index">[] | null, declined = false) {
    if (!enabled) return;
    const key = JSON.stringify(documents);
    if (declined || last !== key) {
      last = key;
      window.parent.postMessage({ channel, documents, declined }, origin);
    }
  }

  async function update(action: string, id?: number) {
    if (!enabled || (!visible && action === "sync")) return;
    const api = (window as Window & { figcraft?: Figcraft }).figcraft;
    if (!api || document.getElementById("figcraft_stopped")) {
      publish(null);
      return;
    }
    let declined = false;
    let closed = false;
    if (action === "new") {
      const names = new Set((await api.execute("doc.list", {})).map((tab) => tab.name));
      let name = "Untitled";
      for (let i = 2; names.has(name); i++) name = `Untitled ${i}`;
      if (enabled) await api.execute("file.new", { name });
    } else if (action === "switch" || action === "duplicate" || action === "close") {
      // FigCraft addresses tabs by position. Re-resolve after any earlier close or reorder.
      const tab = (await api.execute("doc.list", {})).find((item) => item.id === id);
      if (tab && enabled) {
        const { index } = tab;
        if (action === "duplicate") {
          if (!tab.active) await api.execute("doc.switch", { index });
          const active = (await api.execute("doc.list", {})).find((item) => item.active);
          if (enabled && active?.id === id) await api.execute("file.duplicate", {});
        } else if (action === "switch") await api.execute("doc.switch", { index });
        else {
          try {
            await api.execute("file.close", { index });
            closed = true;
          } catch (error) {
            const open = (await api.execute("doc.list", {})).find((item) => item.id === id);
            if (!open?.dirty) throw error;
            await api.execute("doc.switch", { index: open.index });
            declined = true;
          }
        }
      }
    }
    if (
      enabled &&
      (declined || action === "duplicate" || action === "new" || action === "switch")
    ) {
      document.getElementById("figcraft_canvas")?.focus({ preventScroll: true });
    }
    const [tabs, ui] = await Promise.all([api.execute("doc.list", {}), api.uiInspect()]);
    if (enabled && closed && tabs.length === 0) {
      window.parent.postMessage({ channel, closedLastDocument: true }, origin);
      return;
    }
    const editor =
      ui.home === false && ui.presenting === false && !ui.viewOnly && ui.presentTabs.length === 0;
    publish(
      editor ? tabs.map(({ id, name, dirty, active }) => ({ id, name, dirty, active })) : null,
      declined,
    );
  }

  function enqueue(action: string, id?: number) {
    pending = pending
      .then(() => update(action, id))
      .catch(() => {
        // The WASM engine pauses while hidden. Its timeout says nothing about the open files.
        if (visible) publish(null);
      });
  }

  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.channel !== channel
    )
      return;
    const { action, id } = event.data;
    if (action === "off" || action === "sync") {
      enabled = action === "sync";
      last = "";
      if (enabled) enqueue("sync");
    } else if (
      enabled &&
      (action === "new" ||
        ((action === "switch" || action === "duplicate" || action === "close") &&
          Number.isSafeInteger(id)))
    ) {
      enqueue(action, id);
    }
  });

  new IntersectionObserver(([entry]) => {
    if (!entry || visible === entry.isIntersecting) return;
    visible = entry.isIntersecting;
    window.clearTimeout(timer);
    if (visible && enabled) enqueue("sync");
  }).observe(document.documentElement);

  function refresh() {
    if (!enabled || !visible) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => enqueue("sync"), 100);
  }
  for (const event of ["pointerup", "keyup", "change", "drop", "paste", "focus"]) {
    window.addEventListener(event, refresh, true);
  }
  // A native save can finish after the last input or focus event. FigCraft applies
  // its snapshot before the next doc.list, preserving edits made during the write.
  window.addEventListener("agentNative.download", refresh);
  // WASM removes its loading element when ready and appends a stop notice on failure.
  const loading = document.getElementById("figcraft_loading");
  new MutationObserver((changes) => {
    if (document.getElementById("figcraft_stopped")) publish(null);
    else if (loading && changes.some((change) => Array.from(change.removedNodes).includes(loading)))
      refresh();
  }).observe(document.body, { childList: true });
}

export function figcraftTabsScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
) {
  if (
    url.host !== "figcraft.artcraft.invalid" ||
    (url.pathname !== "/" && url.pathname !== "/index.html") ||
    !url.searchParams.has("control") ||
    app.version !== "0.20.0" ||
    app.sha256 !== "cc35a8151ceaf5ebd8651069c8d02279d88e1f6d577175eddf48afd4b77577d8"
  )
    return;
  return `<script>(${installTabs.toString()})(${JSON.stringify(origin)});</script>`;
}
