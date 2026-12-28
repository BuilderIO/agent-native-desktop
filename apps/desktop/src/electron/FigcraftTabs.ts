import { editorDownloads } from "@agent-native/shell/artcraftCatalog";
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
  request(
    method: "document.inspect",
    params: object,
  ): Promise<{
    id: number;
    name: string;
    dirty: boolean;
    path: unknown;
    kind: string;
    currentPage: number;
    pages: { id: number; name: string; type: string; children?: unknown[]; childCount?: number }[];
    selection: unknown[];
    textEdit: unknown;
    history: { undo: unknown[]; redo: number };
    styles: unknown[];
    images: number;
    variables: number;
  }>;
  uiInspect(): Promise<{
    classicTools?: { on: boolean };
    pendingOpens: number;
    tabs: { live: unknown }[];
    comments: { draft: unknown; editing: unknown };
    home: boolean;
    presenting: boolean;
    viewOnly: unknown;
    presentTabs: unknown[];
  }>;
};

// This function runs entirely inside the sandboxed editor. Keep it free of module references.
function installTabs(origin: string, original: boolean) {
  if (window === window.parent) return;
  const channel = "figcraft:tabs";
  let enabled = false;
  let visible = true;
  let focusCanvasOnWindowFocus = false;
  let pending = Promise.resolve();
  let timer: number | undefined;
  let last = "";
  // Requests that arrived while hidden. The host lays a hidden pane out and asks at once, before
  // the observer below has seen the change.
  const unanswered: number[] = [];

  // Native files don't contain the undo stack or the internal clipboard.
  // Once this guest has been used, even Save or Undo cannot make it fresh.
  let touched = false;
  for (const type of [
    "pointerdown",
    "keydown",
    "beforeinput",
    "compositionstart",
    "cut",
    "copy",
    "paste",
    "drop",
    "wheel",
    "change",
    "agentNative.download",
    "agent-native:figcraft-restored",
  ])
    window.addEventListener(
      type,
      () => {
        touched = true;
      },
      true,
    );

  async function fresh(classic: boolean) {
    const api = (window as Window & { figcraft?: Figcraft }).figcraft;
    if (!api || touched || document.getElementById("figcraft_stopped")) return false;
    const [tabs, ui, doc] = await Promise.all([
      api.execute("doc.list", {}),
      api.uiInspect(),
      api.request("document.inspect", { depth: 1 }),
    ]);
    const [tab] = tabs;
    const [page] = doc.pages;
    return (
      !touched &&
      !document.getElementById("figcraft_stopped") &&
      (classic ? ui.classicTools?.on === true : ui.classicTools === undefined) &&
      ui.home === false &&
      ui.presenting === false &&
      !ui.viewOnly &&
      !ui.presentTabs.length &&
      ui.pendingOpens === 0 &&
      ui.tabs.length === 1 &&
      ui.tabs[0]?.live === null &&
      ui.comments.draft === null &&
      ui.comments.editing === null &&
      tabs.length === 1 &&
      tab?.id === 1 &&
      tab.active &&
      tab.dirty === false &&
      doc.id === tab.id &&
      tab.name === "Untitled" &&
      doc.name === tab.name &&
      doc.dirty === false &&
      doc.textEdit === null &&
      doc.path === null &&
      doc.kind === "design" &&
      doc.history.undo.length === 0 &&
      doc.history.redo === 0 &&
      doc.selection.length === 0 &&
      doc.images === 0 &&
      doc.styles.length === 0 &&
      doc.variables === 0 &&
      doc.pages.length === 1 &&
      page?.id === 1 &&
      doc.currentPage === 1 &&
      page.type === "PAGE" &&
      page.name === "Page 1" &&
      !page.children?.length &&
      !page.childCount
    );
  }

  // A sync reply echoes its request id and is sent even when nothing changed, so the host can
  // tell an answer to its own request from an older read that happens to finish afterwards.
  function publish(
    documents: Omit<DocumentTab, "index">[] | null,
    declined = false,
    syncId?: number,
  ) {
    if (!enabled) return;
    const key = JSON.stringify(documents);
    if (declined || syncId !== undefined || last !== key) {
      last = key;
      // A modified tab list can still display titles and veto leaving, but cannot certify clean.
      const confirmed = syncId !== undefined && (original || documents?.some((doc) => doc.dirty));
      window.parent.postMessage(
        { channel, documents, declined, ...(confirmed ? { syncId } : {}) },
        origin,
      );
    }
  }

  function focusCanvasIfIdle() {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) {
      document.getElementById("figcraft_canvas")?.focus({ preventScroll: true });
    }
  }

  async function update(action: string, id?: number, syncId?: number) {
    if (!enabled) return;
    if (!visible && action === "sync") {
      if (syncId !== undefined) unanswered.push(syncId);
      return;
    }
    const api = (window as Window & { figcraft?: Figcraft }).figcraft;
    if (!api || document.getElementById("figcraft_stopped")) {
      publish(null);
      return;
    }
    let declined = false;
    let closed = false;
    if (
      (action === "new" || action === "switch" || action === "duplicate") &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      const pendingFlush: Promise<unknown>[] = [];
      window.dispatchEvent(
        new CustomEvent("agent-native:figcraft-flush", { detail: { pending: pendingFlush } }),
      );
      if (pendingFlush.length) await Promise.all(pendingFlush).catch(() => undefined);
    }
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
      (action === "new" || action === "switch" || action === "duplicate" || closed) &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      window.dispatchEvent(new CustomEvent("agent-native:figcraft-mutated"));
    }
    const [tabs, ui] = await Promise.all([api.execute("doc.list", {}), api.uiInspect()]);
    if (enabled && closed && tabs.length === 0) {
      window.parent.postMessage({ channel, closedLastDocument: true }, origin);
      return;
    }
    if (
      enabled &&
      (declined || closed || action === "duplicate" || action === "new" || action === "switch")
    ) {
      if (typeof document.hasFocus === "function" && document.hasFocus()) {
        focusCanvasOnWindowFocus = false;
        focusCanvasIfIdle();
      } else {
        focusCanvasOnWindowFocus = true;
      }
    }
    const editor =
      ui.home === false && ui.presenting === false && !ui.viewOnly && ui.presentTabs.length === 0;
    publish(
      editor ? tabs.map(({ id, name, dirty, active }) => ({ id, name, dirty, active })) : null,
      declined,
      syncId,
    );
  }

  function enqueue(action: string, id?: number, syncId?: number) {
    pending = pending
      .then(() => update(action, id, syncId))
      .catch(() => {
        // The WASM engine pauses while hidden. Its timeout says nothing about the open files.
        if (visible) publish(null);
      });
  }

  window.addEventListener("focus", () => {
    if (!enabled || !focusCanvasOnWindowFocus) return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    focusCanvasOnWindowFocus = false;
    focusCanvasIfIdle();
  });

  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.channel !== channel
    )
      return;
    const { action, id } = event.data;
    const syncId = Number.isSafeInteger(event.data.syncId) ? event.data.syncId : undefined;
    if (action === "probe-stock" || action === "probe-classic") {
      const reply = event.ports[0];
      if (!reply) return;
      const check = () => {
        void fresh(action === "probe-classic")
          .catch(() => false)
          .then((ok) => {
            reply.postMessage(ok, []);
            reply.close();
          });
      };
      const loading = document.getElementById("figcraft_loading");
      if (!loading) check();
      else {
        const observer = new MutationObserver(() => {
          if (loading.isConnected && !document.getElementById("figcraft_stopped")) return;
          observer.disconnect();
          check();
        });
        observer.observe(document.body, { childList: true });
      }
      return;
    }
    if (action === "off" || action === "sync") {
      enabled = action === "sync";
      if (!enabled) focusCanvasOnWindowFocus = false;
      last = "";
      if (enabled) enqueue("sync", undefined, syncId);
    } else if (
      enabled &&
      (action === "new" ||
        ((action === "switch" || action === "duplicate" || action === "close") &&
          Number.isSafeInteger(id)))
    ) {
      touched = true;
      enqueue(action, id);
    }
  });

  new IntersectionObserver(([entry]) => {
    if (!entry || visible === entry.isIntersecting) return;
    visible = entry.isIntersecting;
    window.clearTimeout(timer);
    if (!visible || !enabled) return;
    enqueue("sync", undefined, unanswered.shift());
    for (const syncId of unanswered.splice(0)) enqueue("sync", undefined, syncId);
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
  window.addEventListener("agent-native:figcraft-restored", refresh);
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
  edition?: { readonly original?: boolean; readonly id: string },
) {
  if (
    url.host !== "figcraft.artcraft.invalid" ||
    (url.pathname !== "/" && url.pathname !== "/index.html") ||
    !url.searchParams.has("control") ||
    app.version !== "0.20.0" ||
    (app.sha256 !== "cc35a8151ceaf5ebd8651069c8d02279d88e1f6d577175eddf48afd4b77577d8" &&
      (!editorDownloads.figcraft || app.sha256 !== editorDownloads.figcraft.sha256))
  )
    return;
  return `<script>(${installTabs.toString()})(${JSON.stringify(origin)},${!edition || edition.original === true});</script>`;
}
