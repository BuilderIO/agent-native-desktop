import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { injectedDirtyEditors } from "@agent-native/shell/unsavedEditors";
import { catalogFrame } from "./EditorThemeGuest.ts";

type Editor = {
  execute(command: string, args: object): Promise<unknown>;
  request(method: string, args: object): Promise<unknown>;
  uiInspect?(): Promise<{
    documents?: unknown;
    editor?: unknown;
    dialog?: unknown;
    scriptRunning?: unknown;
    background?: unknown;
    home?: unknown;
    presenting?: unknown;
    viewOnly?: unknown;
    presentTabs?: unknown;
  }>;
  // EffectCraft: rejects when browser storage refused a change.
  flush?(): Promise<unknown>;
  info?(): { storage?: { backend?: unknown } };
  // LightCraft: answers with JSON text.
  command?(id: string, params: string): Promise<string>;
};

// Serialized into the offline guest. On each host flush the frame answers whether its
// documents hold unsaved changes. A failed or unreadable answer sends nothing, so the
// host keeps treating the frame as possibly unsaved.
function installDirty(origin: string, id: string) {
  if (window.parent === window) return;
  const channel = "agent-native:dirty";
  const globals = window as unknown as Record<string, Editor | undefined>;
  const any = (list: unknown) =>
    Array.isArray(list) && list.every((item) => typeof item?.dirty === "boolean")
      ? list.some((item: { dirty: boolean }) => item.dirty)
      : undefined;
  const editingText = () =>
    document.activeElement?.matches("input, textarea, [contenteditable=true]");
  const leaving = async () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  // FilmCraft, EffectCraft and LightCraft bring their work back after a restart, but only what
  // reached browser storage. EffectCraft and LightCraft hand a change over within a second.
  let changed = -Infinity;
  const recent = () => performance.now() - changed < 2000;
  for (const type of ["keydown", "pointerup", "paste", "drop"])
    window.addEventListener(
      type,
      (event) => {
        const { key, metaKey } = event as KeyboardEvent;
        // Quitting or closing is not a change.
        if (key === "Meta" || (metaKey && (key === "q" || key === "w"))) return;
        changed = performance.now();
      },
      true,
    );
  const pages: Record<string, () => Promise<unknown>> = {
    mailcraft: leaving,
    solidcraft: leaving,
    pdfcraft: leaving,
  };
  // All windows of FilmCraft, and all of EffectCraft, share one pair of recovery files. Remember the
  // files this page wrote, so that another window's project or a refused write never counts as saved.
  const pair = {
    filmcraft: ["recovery", "meta.json", "snapshot.fcproj"],
    effectcraft: ["effectcraft", "config%2Fsession.json", "config%2Fsession.ecproj"],
  }[id];
  const known = new Map<string, File>();
  // Every open window holds this lock, so more than one means that another can replace the pair at
  // any moment, even while Desktop is still asking the rest.
  const slot = "agent-native-recovery";
  const shared = async () => {
    const { held } = await navigator.locks.query();
    return held!.filter((lock) => lock.name === slot).length !== 1;
  };
  if (pair) {
    const [folder, ...names] = pair;
    void navigator.locks.request(slot, { mode: "shared" }, () => new Promise(() => {}));
    // EffectCraft opens these at its start and rewrites the project only after a change.
    if (id === "effectcraft")
      void navigator.storage
        .getDirectory()
        .then((root) => root.getDirectoryHandle(folder!))
        .then((directory) =>
          names.map(async (name) => {
            const file = await (await directory.getFileHandle(name)).getFile();
            if (!known.has(name) && !(await shared())) known.set(name, file);
          }),
        )
        .then((reads) => Promise.allSettled(reads))
        .catch(() => {});
    const files = FileSystemFileHandle.prototype;
    const create = files.createWritable;
    files.createWritable = async function (...options) {
      const stream = await create.apply(this, options);
      if (!names.includes(this.name)) return stream;
      // An imported file may have the same name in another folder.
      const root = await navigator.storage.getDirectory().catch(() => undefined);
      const path = await root?.resolve(this).catch(() => undefined);
      if (path && path[0] !== folder) return stream;
      const close = stream.close;
      stream.close = async () => {
        known.delete(this.name);
        // FilmCraft writes its project after the details, so an earlier one no longer belongs to them.
        if (id === "filmcraft" && this.name === names[0]) known.delete(names[1]!);
        let closing: Promise<void> | undefined;
        // No other window may replace the file before it is read back, or it would pass for this one's.
        await navigator.locks
          .request(slot + "/" + this.name, async () => {
            await (closing = close.call(stream));
            // The editor's own write is done, so a failed read must not make it look failed.
            const file = await this.getFile().catch(() => undefined);
            // One that is open now could still store a file with the same time and size after this.
            if (file && !(await shared().catch(() => true))) known.set(this.name, file);
          })
          .catch(() => closing ?? close.call(stream));
      };
      return stream;
    };
  }
  // The pair as this page last wrote it, or undefined if either file is missing or may be another's.
  const recovery = async () => {
    if (await shared()) return undefined;
    const [folder, ...names] = pair!;
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder!);
    const stored = await Promise.all(
      names.map(async (name) => (await directory.getFileHandle(name)).getFile()),
    );
    const own = stored.every((file, index) => {
      const last = known.get(names[index]!);
      return last?.lastModified === file.lastModified && last.size === file.size;
    });
    return own ? { details: stored[0]!, project: stored[1]! } : undefined;
  };
  // WordCraft rejects view.switchWindows on its start screen. The inspector lists every
  // document there too, including unsaved work behind the active document.
  const documents = async (api: Editor) => any((await api.uiInspect?.())?.documents);
  const readers: Record<string, (api: Editor) => Promise<unknown>> = {
    // The same reading as FigCraft's unified tab strip: its own tabs, only while a file is open
    // for editing with exactly one active tab.
    figcraft: async (api) => {
      if (!api.uiInspect || document.getElementById("figcraft_stopped")) return undefined;
      const [tabs, ui] = await Promise.all([api.execute("doc.list", {}), api.uiInspect()]);
      const editing =
        ui.home === false &&
        ui.presenting === false &&
        !ui.viewOnly &&
        Array.isArray(ui.presentTabs) &&
        ui.presentTabs.length === 0;
      const active = Array.isArray(tabs) && tabs.filter((tab) => tab?.active === true).length === 1;
      return editing && active ? any(tabs) : undefined;
    },
    wordcraft: async (api) => {
      const dirty = await documents(api);
      // WordCraft's leave guard also covers comment and reply drafts outside the document list.
      if (dirty || (await leaving())) return true;
      return editingText() ? undefined : dirty;
    },
    deckcraft: documents,
    vectorcraft: async (api) => {
      const ui = await api.uiInspect?.();
      const dirty = any(ui?.documents);
      // A tool can still be committing its gesture. The inspector has no tool-editing flag.
      if (dirty || !ui) return dirty;
      return ui.scriptRunning === false &&
        Array.isArray(ui.background) &&
        !ui.background.length &&
        Array.isArray(ui.documents) &&
        !ui.documents.length &&
        !editingText()
        ? false
        : undefined;
    },
    soundcraft: async (api) =>
      ((await api.request("session.inspect", {})) as { dirty?: unknown }).dirty,
    gridcraft: async (api) => {
      const ui = await api.uiInspect?.();
      const dirty = any(ui?.documents);
      // Cell edits and the macro editor's draft have not reached the workbook yet.
      if (dirty) return true;
      return ui?.editor === null && ui.dialog === null && !editingText() ? dirty : undefined;
    },
    filmcraft: async (api) => {
      const project = (await api.execute("project.inspect", {})) as {
        dirty?: unknown;
        revision?: unknown;
      };
      if (project.dirty !== true) return project.dirty;
      const files = await recovery().catch(() => undefined);
      if (!files) return true;
      const details = JSON.parse(await files.details.text());
      return details.dirty !== true || details.revision !== project.revision;
    },
    effectcraft: async (api) => {
      const project = (await api.execute("project.summary", {})) as { dirty?: unknown };
      if (project.dirty !== true) return project.dirty;
      if (recent() || api.info!().storage?.backend !== "opfs") return true;
      return api.flush!().then(
        async () => !(await recovery().catch(() => undefined)),
        () => true,
      );
    },
    lightcraft: async (api) => {
      const stats = JSON.parse(await api.command!("web.stats", "{}"));
      if (typeof stats.dirty !== "boolean") return undefined;
      return (
        recent() || stats.dirty || stats.flushing || !!stats.saveError || stats.storage === "memory"
      );
    },
  };
  window.addEventListener("message", (event) => {
    const data = event.data as { channel?: unknown; syncId?: unknown } | null;
    if (event.source !== window.parent || event.origin !== origin) return;
    if (data?.channel !== channel || typeof data.syncId !== "number") return;
    const api = globals[id];
    const read = pages[id] ?? (api && readers[id]?.bind(null, api));
    if (!read) return;
    const syncId = data.syncId;
    read().then(
      (dirty) => {
        // A save the person cancelled looks finished to the editor. EditorSaveGuest holds its file.
        const held = document.querySelector("[data-agent-native-not-saved]") !== null;
        if (typeof dirty === "boolean")
          window.parent.postMessage({ channel, syncId, dirty: dirty || held }, origin);
      },
      () => {},
    );
  });
}

export function editorDirtyScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
  edition?: { readonly id: string },
): string {
  // MailCraft and SolidCraft use the browser's beforeunload event even on older releases.
  // An open page can outlive an update. Keep version-specific editor APIs pinned.
  const release = artcraftCatalog.find(
    ({ id }) =>
      (id === "mailcraft" || id === "solidcraft") && url.host === id + ".artcraft.invalid",
  )?.web;
  const editor = catalogFrame(url, release ?? app, origin);
  if (!editor || !injectedDirtyEditors.has(editor.id)) return "";
  // The archive pin describes the installed base even when a different build supplies the page.
  if (edition && (editor.id === "vectorcraft" || editor.id === "soundcraft")) return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installDirty.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
