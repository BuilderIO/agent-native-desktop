import { editorDownloads } from "@agent-native/shell/artcraftCatalog";
type SessionDocTab = {
  id: number;
  index: number;
  name: string;
  dirty: boolean;
  active: boolean;
};

type SessionInspect = {
  id: number;
  name: string;
  dirty: boolean;
  kind: string;
  pages: { children?: unknown[]; childCount?: number }[];
  history: { undo: unknown[]; redo: number };
  styles: unknown[];
  images: number;
  variables: number;
};

type SessionFigcraft = {
  execute(command: "doc.list", params: object): Promise<SessionDocTab[]>;
  execute(
    command: "file.saveAs",
    params: { data: true },
  ): Promise<{ name?: unknown; data?: unknown }>;
  execute(command: "file.open", params: { name: string; data: string }): Promise<unknown>;
  execute(command: "file.close" | "doc.switch", params: { index: number }): Promise<unknown>;
  request(method: "document.inspect", params: { depth: number }): Promise<SessionInspect>;
  uiInspect(): Promise<{
    home: boolean;
    presenting: boolean;
    viewOnly: unknown;
    presentTabs: unknown[];
  }>;
};

type PersistedDoc = {
  key: string;
  name: string;
  data: string;
  updatedAt: number;
};

type PersistedSession = {
  version: 1;
  activeKey: string | null;
  docs: PersistedDoc[];
  // Set while stored designs are being opened, so a crash caused by one isn't repeated.
  opening?: boolean;
};

const FIGCRAFT_VERSION = "0.20.0";
const FIGCRAFT_SHA256 = "cc35a8151ceaf5ebd8651069c8d02279d88e1f6d577175eddf48afd4b77577d8";

// Runs inside the sandboxed FigCraft guest (`figcraft.artcraft.invalid`). Keep free of module references.
function installSession(origin: string) {
  if (window === window.parent) return;
  const dbName = "agent-native:figcraft-session";
  const storeName = "session";
  const recordKey = "current";
  const channel = "figcraft:session";
  const debounceMs = 400;

  let touched = false;
  let restoring = false;
  let loaded = false;
  let readFailed = false;
  // Stored designs that have no tab yet. Every save keeps them.
  let unopened: PersistedDoc[] = [];
  let started = false;
  let nextKey = 1;
  let timer: number | undefined;
  let pending = Promise.resolve();
  const idToKey = new Map<number, string>();
  const cachedDocs = new Map<string, PersistedDoc>();

  for (const type of [
    "pointerdown",
    "keydown",
    "beforeinput",
    "compositionstart",
    "cut",
    "copy",
    "paste",
    "drop",
    "change",
    "agentNative.download",
  ]) {
    window.addEventListener(
      type,
      () => {
        touched = true;
      },
      true,
    );
  }

  function openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  /** Undefined means the store could not be read, so what it holds is unknown. */
  async function readSession(): Promise<PersistedSession | null | undefined> {
    const db = await openDb();
    if (!db) return undefined;
    try {
      return await new Promise<PersistedSession | null | undefined>((resolve) => {
        try {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).get(recordKey);
          req.onsuccess = () => {
            const val = req.result as PersistedSession | undefined;
            resolve(val && val.version === 1 && Array.isArray(val.docs) ? val : null);
          };
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
    } finally {
      db.close();
    }
  }

  async function loadSession() {
    const saved = await readSession();
    readFailed = saved === undefined;
    if (readFailed) return null;
    unopened = (saved?.docs ?? []).filter((entry) => typeof entry?.data === "string" && entry.data);
    loaded = true;
    return saved;
  }

  async function writeSession(value: PersistedSession | null): Promise<boolean> {
    const db = await openDb();
    if (!db) return false;
    try {
      return await new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          if (value) store.put(value, recordKey);
          else store.delete(recordKey);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    } finally {
      db.close();
    }
  }

  function getApi(): SessionFigcraft | undefined {
    if (document.getElementById("figcraft_stopped")) return undefined;
    return (window as Window & { figcraft?: SessionFigcraft }).figcraft;
  }

  function isBlankDefault(tabs: SessionDocTab[], doc: SessionInspect): boolean {
    if (tabs.length !== 1) return false;
    const [tab] = tabs;
    const [page] = doc.pages;
    return (
      !!tab &&
      tab.name === "Untitled" &&
      !tab.dirty &&
      doc.name === "Untitled" &&
      !doc.dirty &&
      doc.kind === "design" &&
      doc.history.undo.length === 0 &&
      doc.history.redo === 0 &&
      doc.styles.length === 0 &&
      doc.variables === 0 &&
      doc.images === 0 &&
      doc.pages.length === 1 &&
      !page?.children?.length &&
      !page?.childCount
    );
  }

  function keyFor(id: number): string {
    const existing = idToKey.get(id);
    if (existing) return existing;
    // oxlint-disable-next-line effecttsgo/global-date -- Local per-session key uniqueness inside guest iframe.
    const created = `doc-${Date.now().toString(36)}-${nextKey++}`;
    idToKey.set(id, created);
    return created;
  }

  async function restoreOnce() {
    const saved = await loadSession();
    if (!saved || unopened.length === 0) return;
    if (touched) return;
    const api = getApi();
    if (!api) return;
    const [tabs, ui, doc] = await Promise.all([
      api.execute("doc.list", {}),
      api.uiInspect(),
      api.request("document.inspect", { depth: 1 }),
    ]);
    if (touched || ui.presenting || !!ui.viewOnly || ui.presentTabs.length > 0) return;
    // After a crash FigCraft opens its own recovery copies. Open the other designs beside them.
    const recovered = !isBlankDefault(tabs, doc);
    const initialIds = new Set(tabs.map((tab) => tab.id));
    const activeId = tabs.find((tab) => tab.active)?.id;
    restoring = true;
    try {
      if (recovered) await matchRecovered(api, tabs);
      const toOpen = recovered && saved.opening ? [] : unopened;
      if (toOpen.length > 0) await writeSession({ ...saved, opening: true });
      let restoredCount = 0;
      for (const entry of toOpen) {
        const name =
          typeof entry.name === "string" && entry.name ? entry.name : "Untitled.figcraft";
        try {
          await api.execute("file.open", { name, data: entry.data });
          const after = await api.execute("doc.list", {});
          const opened =
            after.find((tab) => tab.active && !initialIds.has(tab.id) && !idToKey.has(tab.id)) ??
            after.find((tab) => !initialIds.has(tab.id) && !idToKey.has(tab.id));
          if (opened) {
            adopt(opened.id, entry);
            restoredCount += 1;
          }
        } catch {
          // Skip a corrupt entry without blocking remaining designs.
        }
      }
      if (restoredCount > 0 && !recovered) {
        const current = await api.execute("doc.list", {});
        const initialTab = current.find((tab) => initialIds.has(tab.id));
        if (initialTab && current.length > 1) {
          await api.execute("file.close", { index: initialTab.index }).catch(() => undefined);
        }
      }
      const finalTabs = await api.execute("doc.list", {});
      const target = finalTabs.find((tab) =>
        recovered ? tab.id === activeId : idToKey.get(tab.id) === saved.activeKey,
      );
      if (target && !target.active) {
        await api.execute("doc.switch", { index: target.index }).catch(() => undefined);
      }
      if (restoredCount > 0)
        window.dispatchEvent(new CustomEvent("agent-native:figcraft-restored"));
    } finally {
      restoring = false;
      // A design that stops FigCraft does so when it's drawn. Saving again clears the mark.
      window.setTimeout(schedule, 2_000);
    }
  }

  function adopt(id: number, entry: PersistedDoc) {
    idToKey.set(id, entry.key);
    cachedDocs.set(entry.key, entry);
    unopened = unopened.filter((other) => other !== entry);
  }

  /** A stored design with the same content as a recovered tab is that tab. Don't open it twice. */
  async function matchRecovered(api: SessionFigcraft, tabs: SessionDocTab[]) {
    for (const tab of tabs) {
      try {
        const current = await api.execute("doc.list", {});
        const index = current.find((other) => other.id === tab.id)?.index;
        if (index === undefined) continue;
        await api.execute("doc.switch", { index });
        const { data } = await api.execute("file.saveAs", { data: true });
        const same = unopened.find((entry) => entry.data === data);
        if (same) adopt(tab.id, same);
      } catch {
        // Opening a second copy is safer than dropping one.
      }
    }
  }

  async function snapshotNow(): Promise<boolean> {
    if (restoring) return true;
    // Nothing may replace the stored designs before they've been read.
    if (readFailed) await loadSession();
    if (!loaded) return false;
    const api = getApi();
    if (!api) return false;
    const [tabs, ui] = await Promise.all([api.execute("doc.list", {}), api.uiInspect()]);
    if (!Array.isArray(tabs) || ui.presenting || !!ui.viewOnly || ui.presentTabs.length > 0)
      return false;

    const liveIds = new Set(tabs.map((tab) => tab.id));
    for (const [id, key] of idToKey) {
      if (!liveIds.has(id)) {
        idToKey.delete(id);
        cachedDocs.delete(key);
      }
    }

    const activeTab = tabs.find((tab) => tab.active);
    if (activeTab) {
      const key = keyFor(activeTab.id);
      let worthSaving =
        tabs.length > 1 || activeTab.dirty || activeTab.name !== "Untitled" || cachedDocs.has(key);
      if (!worthSaving) {
        const doc = await api.request("document.inspect", { depth: 1 });
        worthSaving = !isBlankDefault(tabs, doc);
      }
      if (worthSaving) {
        const out = await api.execute("file.saveAs", { data: true });
        if (typeof out?.data === "string" && out.data.length > 0) {
          const name =
            typeof out.name === "string" && out.name
              ? out.name
              : `${activeTab.name || "Untitled"}.figcraft`;
          cachedDocs.set(key, {
            key,
            name,
            data: out.data,
            // oxlint-disable-next-line effecttsgo/global-date -- Timestamp metadata for local IndexedDB snapshot.
            updatedAt: Date.now(),
          });
        }
      }
    }

    const docs: PersistedDoc[] = [];
    for (const tab of tabs) {
      const key = idToKey.get(tab.id);
      const entry = key ? cachedDocs.get(key) : undefined;
      if (entry) docs.push(entry);
    }
    docs.push(...unopened);

    if (docs.length === 0) {
      return await writeSession(null);
    }
    const activeKey = activeTab ? (idToKey.get(activeTab.id) ?? null) : null;
    return await writeSession({ version: 1, activeKey, docs });
  }

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = pending.then(work, work);
    pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function flush(): Promise<boolean> {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    return enqueue(() => snapshotNow().catch(() => false));
  }

  function schedule() {
    if (restoring) return;
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      void enqueue(() => snapshotNow().catch(() => false));
    }, debounceMs);
  }

  function startWhenReady() {
    if (started) return;
    const loading = document.getElementById("figcraft_loading");
    if (!loading) {
      started = true;
      void enqueue(() => restoreOnce().catch(() => undefined));
      return;
    }
    const observer = new MutationObserver(() => {
      if (loading.isConnected && !document.getElementById("figcraft_stopped")) return;
      observer.disconnect();
      if (started) return;
      started = true;
      void enqueue(() => restoreOnce().catch(() => undefined));
    });
    observer.observe(document.body, { childList: true });
  }

  for (const event of [
    "pointerup",
    "keyup",
    "change",
    "drop",
    "paste",
    "agentNative.download",
    "agent-native:figcraft-mutated",
  ]) {
    window.addEventListener(event, schedule, true);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flush();
  });
  window.addEventListener("pagehide", () => {
    void flush();
  });

  if (typeof IntersectionObserver !== "undefined") {
    let wasVisible = true;
    new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (wasVisible && !entry.isIntersecting) void flush();
      wasVisible = entry.isIntersecting;
    }).observe(document.documentElement);
  }

  window.addEventListener("agent-native:figcraft-flush", (event) => {
    const detail = (event as CustomEvent<{ pending?: Promise<boolean>[] }>).detail;
    if (Array.isArray(detail?.pending)) detail.pending.push(flush());
    else void flush();
  });

  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.channel !== channel
    )
      return;
    if (event.data?.action !== "flush") return;
    const syncId = Number.isSafeInteger(event.data.syncId) ? event.data.syncId : undefined;
    void flush().then((ok) => {
      window.parent.postMessage(
        { channel, ok, ...(syncId === undefined ? {} : { syncId }) },
        origin,
      );
    });
  });

  startWhenReady();
}

export function figcraftSessionScript(
  url: URL,
  app: { version: string; sha256: string } | undefined,
  origin: string,
): string | undefined {
  if (
    url.host !== "figcraft.artcraft.invalid" ||
    (url.pathname !== "/" && url.pathname !== "/index.html") ||
    !url.searchParams.has("control")
  )
    return undefined;
  if (
    app &&
    (app.version !== FIGCRAFT_VERSION ||
      (app.sha256 !== FIGCRAFT_SHA256 &&
        (!editorDownloads.figcraft || app.sha256 !== editorDownloads.figcraft.sha256)))
  )
    return undefined;
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installSession.toString()})(${target});</script>`;
}
