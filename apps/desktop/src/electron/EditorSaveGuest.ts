import { catalogFrame } from "./EditorThemeGuest.ts";

type Save = { name: string; blob: Blob; order: number; notice?: HTMLElement; earlier?: boolean };

type VectorCraft = {
  uiInspect(): Promise<{ documents: { title: string; dirty: boolean }[] }>;
  execute(command: "document.setSaved", args: { index: number; saved: false }): Promise<unknown>;
};

// Serialized into the offline guest. An editor's web build saves by clicking a download link and
// then counts its document as saved. Desktop shows the save window after that, so a cancelled or
// failed save has to be undone here: the file stays available, and the host sees unsaved work.
function installSaveResult(id: string) {
  const blobs = new Map<string, Blob>();
  const saves = new Map<string, Save>();
  const notices = new Set<Save>();
  let count = 0;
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
    if (blob) saves.set(this.href, { name: this.download, blob, order: count++ });
    report();
    click.call(this);
  };
  // EditorDirtyGuest counts the page as unsaved while a save window or a notice is open.
  const report = () =>
    document.documentElement.toggleAttribute(
      "data-agent-native-not-saved",
      saves.size + notices.size > 0,
    );

  const retry = (kept: Save) => {
    const link = document.createElement("a");
    // Saving it under the same name would replace the newer file.
    link.download = kept.earlier ? kept.name.replace(/(\.[^.]*)?$/, " (earlier)$1") : kept.name;
    link.href = URL.createObjectURL(kept.blob);
    const url = link.href;
    link.click();
    saves.set(url, kept);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const dismiss = (kept: Save) => {
    kept.notice?.remove();
    notices.delete(kept);
    report();
  };
  // Another document can have the same name, so only the same contents settle a kept file.
  const same = async (one: Blob, other: Blob) => {
    if (one.size !== other.size) return false;
    const [a, b] = await Promise.all([one.arrayBuffer(), other.arrayBuffer()]);
    const bytes = new Uint8Array(b);
    return new Uint8Array(a).every((byte, index) => byte === bytes[index]);
  };
  const settle = (saved: Save, completed: boolean) => {
    for (const kept of notices)
      if (kept !== saved && kept.name === saved.name)
        same(kept.blob, saved.blob)
          .catch(() => false)
          .then((settled) => {
            if (settled) return dismiss(kept);
            const text = kept.notice?.firstElementChild;
            if (!completed || !text || kept.order > saved.order) return;
            kept.earlier = true;
            text.textContent = `An earlier “${kept.name}” wasn't saved.`;
          });
  };
  const button = (label: string, press: () => void) => {
    const element = document.createElement("button");
    element.textContent = label;
    element.style.cssText =
      "border:0;border-radius:6px;padding:5px 10px;background:#ffffff26;color:inherit;font:inherit";
    element.addEventListener("click", press);
    return element;
  };
  const stack = document.createElement("div");
  stack.style.cssText =
    "position:fixed;left:50%;bottom:40px;transform:translateX(-50%);z-index:2147483647;display:flex;flex-direction:column;align-items:center;gap:8px;max-width:90%";
  const keep = (kept: Save) => {
    const notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.style.cssText =
      "display:flex;align-items:center;gap:8px;max-width:100%;box-sizing:border-box;padding:7px 8px 7px 14px;border-radius:10px;background:#262626;color:#fff;font:13px system-ui;box-shadow:0 4px 16px #0006";
    const text = document.createElement("span");
    text.textContent = `“${kept.name}” wasn't saved.`;
    text.style.marginRight = "6px";
    notice.append(
      text,
      button("Save…", () => retry(kept)),
      button("Don't save", () => dismiss(kept)),
    );
    kept.notice = notice;
    notices.add(kept);
    stack.append(notice);
    document.body.append(stack);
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
    report();
    const { name } = saved;
    if (state === "completed") {
      if (saved.notice) dismiss(saved);
      return settle(saved, true);
    }
    // A second Cancel in a notice's own save window.
    if (saved.notice) return;
    // Pictures and videos are exports. The document itself is untouched.
    if (/\.(png|jpe?g|gif|webp|tiff?|bmp|mp4|mov|webm)$/i.test(name)) return;
    keep(saved);
    settle(saved, false);
    report();
    // If VectorCraft can't answer, the notice still holds the drawing.
    if (id === "vectorcraft") markUnsaved(name).catch(() => {});
  });
}

export function editorSaveScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const id = catalogFrame(url, app, origin)?.id;
  // The team builds of FigCraft and PhotoCraft wait for the save window themselves. NoteCraft keeps
  // its notes in its own storage, so its downloads are only copies.
  if (!id || ["figcraft", "photocraft", "notecraft"].includes(id)) return "";
  return `<script>(${installSaveResult.toString()})(${JSON.stringify(id)});</script>`;
}
