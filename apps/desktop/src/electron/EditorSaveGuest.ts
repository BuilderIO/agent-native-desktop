import { catalogFrame } from "./EditorThemeGuest.ts";

type Save = { name: string; blob: Blob; order: number; notice?: HTMLElement };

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
  // When the newest completed save under each name began, in any window of this app.
  const newest = new Map<string, number>();
  const windows = new BroadcastChannel("agent-native-saves");
  // Equal times come from two windows, so their order is unknown.
  const earlier = (kept: Save) => (newest.get(kept.name) ?? 0) >= kept.order;
  let last = 0;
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
  const PENDING_OPEN_ATTR = "data-agent-native-pending-open";
  let tickSaveUrl: string | null = null;
  let tickOpen: HTMLInputElement | null = null;
  let pendingOpen: { input: HTMLInputElement; saveUrl: string } | null = null;
  const setPendingOpen = (next: { input: HTMLInputElement; saveUrl: string } | null) => {
    pendingOpen = next;
    if (next) document.documentElement.setAttribute(PENDING_OPEN_ATTR, next.saveUrl);
    else document.documentElement.removeAttribute(PENDING_OPEN_ATTR);
  };
  const cancelOpen = (input: HTMLInputElement | null) => {
    if (input) input.dispatchEvent(new Event("cancel"));
  };
  const flushOpenFor = (url: string) => {
    if (!pendingOpen || pendingOpen.saveUrl !== url) return;
    const held = pendingOpen.input;
    setPendingOpen(null);
    const activation =
      typeof navigator === "undefined"
        ? undefined
        : (navigator as Navigator & { userActivation?: { readonly isActive: boolean } })
            .userActivation;
    if (activation && !activation.isActive) {
      cancelOpen(held);
      return;
    }
    try {
      click.call(held);
    } catch {
      cancelOpen(held);
    }
  };
  HTMLAnchorElement.prototype.click = function () {
    const blob = this.download && blobs.get(this.href);
    // Other windows compare it too, so it is a time, and never the same twice.
    if (blob) {
      // oxlint-disable-next-line effecttsgo/global-date -- Serialized guest code runs in an isolated browser frame without Effect.
      last = Math.max(Date.now(), last + 1);
      const url = this.href;
      saves.set(url, { name: this.download, blob, order: last });
      tickSaveUrl = url;
      if (tickOpen) {
        // Open came first in the same tick; hold it for this save so Save always runs first.
        if (pendingOpen && pendingOpen.input !== tickOpen) cancelOpen(pendingOpen.input);
        setPendingOpen({ input: tickOpen, saveUrl: url });
        tickOpen = null;
      }
      queueMicrotask(() => {
        if (tickSaveUrl === url) tickSaveUrl = null;
      });
    }
    report();
    click.call(this);
  };
  // Saving and opening in the same tick races two native sheets on the same window:
  // either Open suppresses Save (silent loss) or Save collides with the file chooser and
  // leaves Open stuck. Hold Open only against a save triggered in the same tick (in either
  // order); a later Cmd+O from a new user action is never blocked by an old or slow save.
  HTMLInputElement.prototype.click = function () {
    if (this.type !== "file") {
      click.call(this);
      return;
    }
    if (tickSaveUrl) {
      if (pendingOpen && pendingOpen.input !== this) cancelOpen(pendingOpen.input);
      setPendingOpen({ input: this, saveUrl: tickSaveUrl });
      return;
    }
    // A new user action in a later tick means no modal save sheet is blocking this window.
    // Drop any stale held request from an earlier save and defer by one microtask only in
    // case a save fires later in this same tick.
    if (pendingOpen) {
      cancelOpen(pendingOpen.input);
      setPendingOpen(null);
    }
    if (tickOpen && tickOpen !== this) cancelOpen(tickOpen);
    tickOpen = this;
    const target = this;
    queueMicrotask(() => {
      if (tickOpen === target) {
        tickOpen = null;
        click.call(target);
      }
    });
  };
  window.addEventListener("pagehide", () => {
    tickOpen = null;
    setPendingOpen(null);
  });
  // EditorDirtyGuest counts the page as unsaved while a save window or a notice is open.
  const report = () =>
    document.documentElement.toggleAttribute(
      "data-agent-native-not-saved",
      saves.size + notices.size > 0,
    );

  const retry = (kept: Save) => {
    const link = document.createElement("a");
    // Under the same name it would replace the newer file. Its time tells older files apart too.
    // oxlint-disable-next-line effecttsgo/global-date -- Serialized guest code runs in an isolated browser frame without Effect.
    const time = new Date(kept.order);
    const clock = time.toTimeString().slice(0, 8).replaceAll(":", ".");
    const part = String(time.getMilliseconds()).padStart(3, "0");
    link.download = earlier(kept)
      ? kept.name.replace(/(\.[^.]*)?$/, ` (earlier ${clock}.${part})$1`)
      : kept.name;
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
  // The same contents under the same name need one notice at most, and none once they are saved.
  const settle = (saved: Save) => {
    for (const kept of notices)
      if (kept !== saved && kept.name === saved.name)
        same(kept.blob, saved.blob)
          .then((settled) => settled && dismiss(kept))
          .catch(() => {});
  };
  const describe = (kept: Save) => {
    const text = kept.notice?.firstElementChild;
    if (text)
      text.textContent = `${earlier(kept) ? "An earlier " : ""}“${kept.name}” wasn't saved.`;
  };
  const complete = (name: string, order: number) => {
    newest.set(name, Math.max(order, newest.get(name) ?? 0));
    notices.forEach(describe);
  };
  windows.addEventListener("message", (event) => {
    const { name, order } = (event as MessageEvent<{ name: string; order: number }>).data;
    complete(name, order);
  });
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
    text.style.marginRight = "6px";
    notice.append(
      text,
      button("Save…", () => retry(kept)),
      button("Don't save", () => dismiss(kept)),
    );
    kept.notice = notice;
    describe(kept);
    notices.add(kept);
    stack.append(notice);
    document.body.append(stack);
  };

  // Its Save and Save As name the drawing after the file, and its exports don't.
  const markUnsaved = async (name: string) => {
    const api = (window as unknown as { vectorcraft: VectorCraft }).vectorcraft;
    const { documents } = await api.uiInspect();
    const index = documents.findIndex((drawing) => drawing.title === name);
    // With two of that name there is no telling which was saved. The notice still holds the file.
    if (index < 0 || documents.some((drawing, other) => drawing.title === name && other !== index))
      return;
    if (!documents[index]!.dirty) await api.execute("document.setSaved", { index, saved: false });
  };

  window.addEventListener("agentNative.download", (event) => {
    const { url, state } = (event as CustomEvent<{ url: string; state: string }>).detail;
    const saved = saves.get(url);
    if (!saved) return;
    saves.delete(url);
    report();
    try {
      const { name } = saved;
      if (state === "completed") {
        // An earlier file was offered under another name, so it didn't replace the newest.
        if (!earlier(saved)) {
          complete(name, saved.order);
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A BroadcastChannel only reaches its own origin.
          windows.postMessage({ name, order: saved.order });
        }
        if (saved.notice) dismiss(saved);
        settle(saved);
        return;
      }
      // A second Cancel in a notice's own save window.
      if (saved.notice) return;
      // Pictures and videos are exports. The document itself is untouched.
      if (/\.(png|jpe?g|gif|webp|tiff?|bmp|mp4|mov|webm)$/i.test(name)) return;
      keep(saved);
      settle(saved);
      report();
      // If VectorCraft can't answer, the notice still holds the drawing.
      if (id === "vectorcraft") markUnsaved(name).catch(() => {});
    } finally {
      flushOpenFor(url);
    }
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
