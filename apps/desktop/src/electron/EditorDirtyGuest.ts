import { catalogFrame } from "./EditorThemeGuest.ts";

type Editor = {
  execute(command: string, args: object): Promise<unknown>;
  request(method: string, args: object): Promise<unknown>;
  uiInspect?(): Promise<{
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
  // MailCraft and SolidCraft keep this to their own "leave this page?" question.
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
  };
  // FilmCraft writes its recovery details and then the project. Only a project written by this page,
  // after details that name its current revision, holds the latest change.
  const recovered = async (revision: unknown) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("recovery");
    const [meta, project] = await Promise.all(
      ["meta.json", "snapshot.fcproj"].map(async (name) =>
        (await folder.getFileHandle(name)).getFile(),
      ),
    );
    const details = JSON.parse(await meta!.text());
    return (
      details.dirty === true &&
      details.revision === revision &&
      meta!.lastModified >= performance.timeOrigin &&
      project!.lastModified >= meta!.lastModified
    );
  };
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
    deckcraft: async (api) => ((await api.execute("file.info", {})) as { dirty?: unknown }).dirty,
    gridcraft: async (api) => any(await api.request("window.list", {})),
    wordcraft: async (api) =>
      any(((await api.execute("view.switchWindows", {})) as { documents?: unknown }).documents),
    filmcraft: async (api) => {
      const project = (await api.execute("project.inspect", {})) as {
        dirty?: unknown;
        revision?: unknown;
      };
      if (project.dirty !== true) return project.dirty;
      return !(await recovered(project.revision).catch(() => false));
    },
    effectcraft: async (api) => {
      if (recent() || api.info!().storage?.backend === "memory") return true;
      return api.flush!().then(
        () => false,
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
): string {
  const editor = catalogFrame(url, app, origin);
  const reports = [
    "wordcraft",
    "deckcraft",
    "gridcraft",
    "figcraft",
    "mailcraft",
    "solidcraft",
    "filmcraft",
    "effectcraft",
    "lightcraft",
  ];
  if (!editor || !reports.includes(editor.id)) return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installDirty.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
