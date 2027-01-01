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
    opening?: unknown;
    placing?: unknown;
    dialogs?: unknown;
    fileDialog?: unknown;
    focus?: { keyboardInput?: unknown };
    session?: { documents?: unknown; running?: unknown };
    closePrompt?: unknown;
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

// JS Paint's deferred app-state.js declares these with let, not as window properties.
declare let saved: boolean;
declare const pointer_active: boolean;
declare const textbox: unknown;
declare const selection: unknown;

// Serialized into the offline guest. On each host flush the frame answers whether its
// documents hold unsaved changes. A failed or unreadable answer sends nothing, so the
// host keeps treating the frame as possibly unsaved.
function installDirty(origin: string, id: string, original: boolean) {
  if (window.parent === window) return;
  const channel = "agent-native:dirty";
  const globals = window as unknown as Record<string, Editor | undefined>;
  const any = (list: unknown) =>
    Array.isArray(list) && list.every((item) => typeof item?.dirty === "boolean")
      ? list.some((item: { dirty: boolean }) => item.dirty)
      : undefined;
  const editingText = () => {
    const active = document.activeElement;
    return (
      active?.matches("input, textarea") ||
      (active && "isContentEditable" in active && active.isContentEditable === true)
    );
  };
  const leaving = async () => {
    const event = document.createEvent("BeforeUnloadEvent");
    event.initEvent("beforeunload", false, true);
    window.dispatchEvent(event);
    return event.defaultPrevented || event.returnValue !== "";
  };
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
  // These pinned builds start with an empty session and have no complete dirty query.
  // TextureCraft can lag one frame behind a dab. Never infer clean again after input.
  const startupOnly = ["texturecraft", "designcraft", "materialcraft"].includes(id);
  if (startupOnly) {
    for (const type of [
      "pointerdown",
      "beforeinput",
      "input",
      "compositionstart",
      "cut",
      "change",
      "wheel",
      "agentNative.download",
    ])
      window.addEventListener(
        type,
        () => {
          changed = performance.now();
        },
        true,
      );
  }
  const startup = async () => {
    await new Promise(requestAnimationFrame);
    if (await leaving()) return true;
    const canvas = document.getElementById(id + "_canvas");
    if (
      !canvas ||
      canvas.style.visibility === "hidden" ||
      document.getElementById(id + "_loading") ||
      location.search ||
      changed !== -Infinity
    )
      return undefined;
    return false;
  };
  if (id === "jspaint") {
    // Paint marks a download saved before Desktop shows the file picker. A successful
    // download must never clear a stroke made while the picker was open.
    window.addEventListener("agentNative.download", (event) => {
      const { state } = (event as CustomEvent<{ state: string }>).detail;
      if ((state === "cancelled" || state === "interrupted") && typeof saved === "boolean")
        saved = false;
    });
  }
  const pages: Record<string, () => Promise<unknown>> = {
    jspaint: async () =>
      typeof saved === "boolean" ? !saved || pointer_active || !!textbox || !!selection : undefined,
    texturecraft: startup,
    materialcraft: startup,
    designcraft: startup,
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
      return (await leaving()) || dirty;
    },
    deckcraft: documents,
    cadcraft: async (api) => {
      const ui = await api.uiInspect?.();
      const dirty = any(ui?.session?.documents);
      // MTEXT and TEXTEDIT hold input outside the drawing until OK.
      if (dirty) return true;
      return ui?.session?.running === null &&
        ui.focus?.keyboardInput === false &&
        ui.closePrompt === null
        ? dirty
        : undefined;
    },
    vectorcraft: async (api) => {
      if (!api.uiInspect) return undefined;
      let ui = await api.uiInspect();
      const dirty = any(ui.documents);
      if (dirty !== false || !Array.isArray(ui.documents)) return dirty;
      if (ui.scriptRunning !== false || editingText()) return undefined;
      if (ui.documents.length) {
        // Unlike ui.inspect, document.find waits for pending tool edits. Don't select the matches.
        const result = await api.execute("document.find", {
          kind: "Layer",
          limit: 0,
          select: false,
        });
        if (
          !result ||
          typeof result !== "object" ||
          !("total" in result) ||
          !Number.isSafeInteger(result.total)
        )
          return undefined;
        ui = await api.uiInspect();
      }
      const current = any(ui.documents);
      if (current) return true;
      const idle = [ui.background, ui.opening, ui.placing, ui.dialogs].every(
        (jobs) => Array.isArray(jobs) && jobs.length === 0,
      );
      return idle && ui.fileDialog === null && ui.scriptRunning === false ? current : undefined;
    },
    soundcraft: async (api) =>
      ((await api.request("session.inspect", {})) as { dirty?: unknown }).dirty,
    gridcraft: async (api) => {
      const ui = await api.uiInspect?.();
      const dirty = any(ui?.documents);
      // Cell edits and the macro editor's draft have not reached the workbook yet.
      if (dirty) return true;
      return ui?.editor === null && ui.dialog === null ? dirty : undefined;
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
  window.addEventListener("agentNative.discarded", () => {
    window.parent.postMessage({ channel, discarded: true }, origin);
  });
  window.addEventListener("message", (event) => {
    const data = event.data as { channel?: unknown; syncId?: unknown; discard?: unknown } | null;
    if (event.source !== window.parent || event.origin !== origin) return;
    if (data?.channel !== channel) return;
    // Editors that keep copies of unsaved work listen for this and answer once they are gone.
    if (typeof data.discard === "boolean")
      window.dispatchEvent(new CustomEvent("agentNative.discard", { detail: data.discard }));
    if (typeof data.syncId !== "number") return;
    const api = globals[id];
    const read = pages[id] ?? (api && readers[id]?.bind(null, api));
    if (!read) return;
    const syncId = data.syncId;
    read().then(
      (dirty) => {
        // A save the person cancelled looks finished to the editor. EditorSaveGuest holds its file.
        const held = document.querySelector("[data-agent-native-not-saved]") !== null;
        if (held || dirty === true || (original && dirty === false && !editingText()))
          window.parent.postMessage({ channel, syncId, dirty: held || dirty === true }, origin);
      },
      () => {},
    );
  });
}

export function editorDirtyScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
  edition?: { readonly id: string; readonly original?: boolean },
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
  const original = !edition || edition.original === true;
  return `<script>${dirtySource(origin, editor.id, original)}</script>`;
}

function dirtySource(origin: string, id: string, original: boolean) {
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `(${installDirty.toString()})(${target},${JSON.stringify(id)},${original});`;
}

// JS Paint's own policy allows same-origin scripts and blocks inline scripts.
export const paintDirtyPath = "/_desktop/paint-dirty.js";

export function paintDirtySource(origin: string, edition: { readonly original?: boolean }) {
  return dirtySource(origin, "jspaint", edition.original === true);
}
