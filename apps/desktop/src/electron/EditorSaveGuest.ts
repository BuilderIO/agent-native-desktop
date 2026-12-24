import { catalogEditor } from "./EditorThemeGuest.ts";

type VectorCraft = {
  uiInspect(): Promise<{ documents: { title: string; dirty: boolean }[] }>;
  execute(command: "document.setSaved", args: { index: number; saved: false }): Promise<unknown>;
};

// Serialized into the offline guest. An editor's web build saves by clicking a download link and
// then counts its document as saved. Desktop shows the save window after that, so a cancelled or
// failed save has to be undone here: the file stays available, and the host sees unsaved work.
function installSaveResult(id: string) {
  const blobs = new Map<string, Blob>();
  const saves = new Map<string, { name: string; blob: Blob }>();
  const notices = new Map<string, HTMLElement>();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    const url = create(object);
    if (object instanceof Blob) blobs.set(url, object);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
    revoke(url);
  };
  // SolidCraft's link is never in the page, so its click reaches no listener.
  const click = HTMLElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    const blob = this.download && blobs.get(this.href);
    if (blob) saves.set(this.href, { name: this.download, blob });
    click.call(this);
  };

  const save = (name: string, blob: Blob) => {
    const link = document.createElement("a");
    link.download = name;
    link.href = URL.createObjectURL(blob);
    const url = link.href;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const dismiss = (name: string) => {
    notices.get(name)?.remove();
    notices.delete(name);
  };
  const button = (label: string, press: () => void) => {
    const element = document.createElement("button");
    element.textContent = label;
    element.style.cssText =
      "border:0;border-radius:6px;padding:5px 10px;background:#ffffff26;color:inherit;font:inherit";
    element.addEventListener("click", press);
    return element;
  };
  const keep = (name: string, blob: Blob) => {
    dismiss(name);
    const notice = document.createElement("div");
    notice.dataset.agentNativeNotSaved = "";
    notice.setAttribute("role", "alert");
    notice.style.cssText = `position:fixed;left:50%;bottom:${40 + notices.size * 48}px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:8px;max-width:90%;box-sizing:border-box;padding:7px 8px 7px 14px;border-radius:10px;background:#262626;color:#fff;font:13px system-ui;box-shadow:0 4px 16px #0006`;
    const text = document.createElement("span");
    text.textContent = `“${name}” wasn't saved.`;
    text.style.marginRight = "6px";
    notice.append(
      text,
      button("Save…", () => save(name, blob)),
      button("Don't save", () => dismiss(name)),
    );
    notices.set(name, notice);
    document.body.append(notice);
  };

  // Its Save and Save As name the drawing after the file, and its exports don't.
  const markUnsaved = async (name: string) => {
    const api = (window as unknown as { vectorcraft: VectorCraft }).vectorcraft;
    const { documents } = await api.uiInspect();
    for (const [index, drawing] of documents.entries())
      if (drawing.title === name && !drawing.dirty)
        await api.execute("document.setSaved", { index, saved: false });
  };

  window.addEventListener("agentNative.download", (event) => {
    const { url, state } = (event as CustomEvent<{ url: string; state: string }>).detail;
    const saved = saves.get(url);
    if (!saved) return;
    saves.delete(url);
    const { name, blob } = saved;
    if (state === "completed") return dismiss(name);
    // Pictures and videos are exports. The document itself is untouched.
    if (/\.(png|jpe?g|gif|webp|tiff?|bmp|mp4|mov|webm)$/i.test(name)) return;
    keep(name, blob);
    // If VectorCraft can't answer, the notice still holds the drawing.
    if (id === "vectorcraft") markUnsaved(name).catch(() => {});
  });
}

export function editorSaveScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const id = catalogEditor(url, app, origin)?.id;
  // The team builds of these two wait for the save window themselves.
  if (!id || id === "figcraft" || id === "photocraft") return "";
  return `<script>(${installSaveResult.toString()})(${JSON.stringify(id)});</script>`;
}
