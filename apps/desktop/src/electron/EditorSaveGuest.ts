import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { catalogFrame } from "./EditorThemeGuest.ts";

type Save = {
  name: string;
  blob: Blob;
  order: number;
  drawing?: Promise<number | "changed" | undefined>;
  uid?: number;
  offerCurrent?: () => void;
  notice?: HTMLElement;
};

type VectorCraft = {
  docInspect(args: { ids: number[] }): Promise<{ uid: number; title: string }>;
  execute(command: "file.save", args: object): Promise<unknown>;
  uiInspect(): Promise<{
    dialogs: unknown[];
    activeDocument?: number;
    documents: { title: string; dirty: boolean }[];
  }>;
  execute(command: "document.setSaved", args: { index: number; saved: false }): Promise<unknown>;
};

// Serialized into the offline guest. An editor's web build saves by clicking a download link and
// then counts its document as saved. Desktop shows the save window after that, so a cancelled or
// failed save has to be undone here: the file stays available, and the host sees unsaved work.
function installSaveResult(id: string, canConfirm: boolean) {
  const vector = () => (window as unknown as { vectorcraft: VectorCraft }).vectorcraft;
  // A drawing's uid survives Save As but is local to this page. Exports don't rename the tab.
  const drawing = async (name?: string) => {
    try {
      const { uid, title } = await vector().docInspect({ ids: [] });
      if (Number.isSafeInteger(uid) && (!name || title === name)) return uid;
    } catch {
      // Older builds may have no document ID. Keep their original bytes.
    }
    return undefined;
  };
  // Close → Save may activate another tab before the download starts. Require the same
  // drawing on both sides of the gesture, never just the active tab after the click.
  // VectorCraft processes queued inspections before handling input. Capture each
  // confirmation afresh: the close question can be for a background drawing.
  let source: Promise<number | undefined> | undefined;
  if (id === "vectorcraft") {
    window.addEventListener(
      "pointerdown",
      () => {
        source = drawing();
      },
      true,
    );
    window.addEventListener(
      "keydown",
      async (event) => {
        // Latin layouts can move S. Fall back to the physical key for other scripts.
        const saveKey =
          event.key.toLowerCase() === "s" || (event.code === "KeyS" && !/^[a-z]$/i.test(event.key));
        const shortcut = (event.metaKey || event.ctrlKey) && saveKey;
        source = shortcut || event.key === "Enter" || event.key === " " ? drawing() : undefined;
        // The canvas consumes Tab. Let dialogs and normal browser tabbing take priority.
        if (
          event.key === "Tab" &&
          !event.shiftKey &&
          notices.size &&
          event.target instanceof HTMLCanvasElement
        ) {
          try {
            const { dialogs } = await vector().uiInspect();
            if (
              event.defaultPrevented &&
              document.activeElement === event.target &&
              !dialogs.length
            )
              stack.querySelector("button")?.focus({ preventScroll: true });
          } catch {
            // Leave focus alone if the editor can't report its open dialogs.
          }
        }
      },
      true,
    );
  }
  const completed = new Map<number, number>();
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
  HTMLAnchorElement.prototype.click = function () {
    const blob = this.download && blobs.get(this.href);
    // Other windows compare it too, so it is a time, and never the same twice.
    if (blob) {
      // oxlint-disable-next-line effecttsgo/global-date -- Serialized guest code runs in an isolated browser frame without Effect.
      last = Math.max(Date.now(), last + 1);
      const save: Save = { name: this.download, blob, order: last };
      const uid = source;
      source = undefined;
      if (uid !== undefined) {
        save.drawing = Promise.all([uid, drawing(save.name)]).then(([prior, active]) =>
          prior === active ? prior : "changed",
        );
      }
      saves.set(this.href, save);
    }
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
    if (!notices.has(kept)) return;
    const link = document.createElement("a");
    // Under the same name it would replace the newer file. Its time tells older files apart too.
    // oxlint-disable-next-line effecttsgo/global-date -- Serialized guest code runs in an isolated browser frame without Effect.
    const time = new Date(kept.order);
    const clock = time.toTimeString().slice(0, 8).replaceAll(":", ".");
    const part = String(time.getMilliseconds()).padStart(3, "0");
    link.download = kept.name.replace(/(\.[^.]*)?$/, ` (earlier ${clock}.${part})$1`);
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
    // Keep mouse presses on the canvas without taking the buttons out of the tab order.
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", (event) => {
      (
        document.querySelector<HTMLElement>("canvas[tabindex]") ??
        document.querySelector<HTMLElement>("canvas")
      )?.focus({ preventScroll: true });
      if (event.detail > 1) return;
      press();
    });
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
    const earlierCopy = "Save earlier copy…";
    let useCopy = true;
    let checking = false;
    const current = "Save current drawing…";
    const save = button(earlierCopy, async () => {
      if (useCopy) return retry(kept);
      if (checking || !notices.has(kept)) return;
      checking = true;
      save.setAttribute("aria-disabled", "true");
      save.textContent = "Checking drawing…";
      let timer: number | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Drawing did not respond")), 5000);
      });
      try {
        const active = await Promise.race([drawing(), timeout]);
        if (!notices.has(kept)) return;
        if (active === kept.uid) {
          source = Promise.resolve(active);
          await Promise.race([vector().execute("file.save", {}), timeout]);
          return;
        }
      } catch {
        // If the editor can't save the current drawing, require a separate, explicit choice.
      } finally {
        window.clearTimeout(timer);
        checking = false;
        save.setAttribute("aria-disabled", "false");
        save.textContent = current;
      }
      useCopy = true;
      save.textContent = earlierCopy;
    });
    kept.offerCurrent = () => {
      if (!useCopy) return;
      useCopy = false;
      save.textContent = current;
    };
    notice.append(
      text,
      save,
      button("Don't save", () => dismiss(kept)),
    );
    kept.notice = notice;
    describe(kept);
    notices.add(kept);
    stack.append(notice);
    document.body.append(stack);
  };

  // After a tab switch, let the editor handle the input before checking for a return.
  if (id === "vectorcraft") {
    const refresh = () => {
      if (!notices.size) return;
      window.requestAnimationFrame(async () => {
        const active = await drawing();
        if (active === undefined) return;
        for (const kept of notices) if (kept.uid === active) kept.offerCurrent?.();
      });
    };
    window.addEventListener("pointerup", refresh, true);
    window.addEventListener("keyup", refresh, true);
  }

  // Its Save and Save As name the drawing after the file, and its exports don't.
  const markUnsaved = async (kept: Save, uid: number | undefined) => {
    const { name } = kept;
    const api = vector();
    const [{ documents, activeDocument }, active] = await Promise.all([
      api.uiInspect(),
      uid === undefined ? undefined : drawing(name),
    ]);
    if (uid !== active) return;
    // Use the active index only with a verified ID. Otherwise require a unique name.
    let index = activeDocument;
    if (uid === undefined || index === undefined) {
      index = documents.findIndex((doc) => doc.title === name);
      if (documents.some((doc, other) => doc.title === name && other !== index)) return;
    }
    const doc = documents[index];
    if (!doc || doc.title !== name || doc.dirty) return;
    if (uid === undefined ? !earlier(kept) : (completed.get(uid) ?? 0) < kept.order)
      await api.execute("document.setSaved", { index, saved: false });
  };

  const download = "agentNative.download";
  window.addEventListener(download, async (event) => {
    const detail = (event as CustomEvent<{ url: string; state: string; name?: string }>).detail;
    const { url, state } = detail;
    const saved = saves.get(url);
    if (!saved) return;
    const { name } = saved;
    if (!canConfirm) {
      event.preventDefault();
    } else if (!saved.notice) {
      // Desktop withholds the chosen name from sibling frames. Only the owner knows this blob.
      if (id === "wordcraft" && state === "completed") detail.name ??= name;
      // Let the editor acknowledge this event before deciding whether to keep a retry.
      await Promise.resolve();
    }
    saves.delete(url);
    report();
    if (canConfirm && event.defaultPrevented && !saved.notice) return;
    if (state === "completed") {
      // An earlier file was offered under another name, so it didn't replace the newest.
      if (!earlier(saved)) {
        complete(name, saved.order);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A BroadcastChannel only reaches its own origin.
        windows.postMessage({ name, order: saved.order });
      }
      if (saved.notice) return dismiss(saved);
    } else {
      // A second Cancel in a notice's own save window.
      if (saved.notice) return;
      // Pictures and videos are exports. The document itself is untouched.
      if (/\.(png|jpe?g|gif|webp|tiff?|bmp|mp4|mov|webm)$/i.test(name)) return;
      keep(saved);
      report();
    }
    // The copy is available immediately, even if the editor never answers.
    const uid = await saved.drawing;
    // A changed tab may now have the same name as the closed one.
    // Without an ID we can still restore the editor's own close prompt by title.
    if (uid === "changed") return;
    if (id === "vectorcraft" && state !== "completed") markUnsaved(saved, uid).catch(() => {});
    if (uid === undefined) return;
    if (state === "completed") {
      completed.set(uid, Math.max(saved.order, completed.get(uid) ?? 0));
      for (const kept of notices) {
        if (kept.uid === uid && kept.order < saved.order) dismiss(kept);
      }
    } else if (notices.has(saved)) {
      if ((completed.get(uid) ?? 0) > saved.order) return dismiss(saved);
      saved.uid = uid;
      saved.offerCurrent?.();
    }
  });

  // WordCraft acknowledges the matching save itself. DeckCraft and GridCraft only listen,
  // so acknowledge after their callback runs. Native dispatch still handles once and abort.
  if (id === "deckcraft" || id === "gridcraft") {
    const wrappers = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
    const listen = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = (...args: Parameters<typeof listen>) => {
      const [type, listener, options] = args;
      if (type !== download || !listener) return listen(...args);
      if (!wrappers.has(listener)) {
        wrappers.set(listener, (event) => {
          if (typeof listener === "function") listener.call(window, event);
          else listener.handleEvent(event);
          const { url } = (event as CustomEvent<{ url: string }>).detail;
          if (saves.has(url)) event.preventDefault();
        });
      }
      listen(type, wrappers.get(listener)!, options);
    };
    window.removeEventListener = (...args: Parameters<typeof remove>) => {
      const [type, listener, options] = args;
      if (type !== download || !listener) return remove(...args);
      remove(type, wrappers.get(listener) ?? listener, options);
    };
  }
}

/** Packaged editors that manage save results themselves (no EditorSaveGuest injection). */
export const SELF_MANAGED_SAVE_EDITORS: ReadonlySet<string> = new Set([
  "figcraft",
  "photocraft",
  "notecraft",
]);

// Their current builds wait for the save window themselves. An installed copy can predate that: a
// cached release, or a person's own edited build. So each page shows which kind it is.
const CONFIRMING_EDITORS: ReadonlySet<string> = new Set(["gridcraft", "deckcraft", "wordcraft"]);

export function editorSaveScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  // After an update, the first open still serves the older cached release.
  const release = artcraftCatalog.find(
    (item) => CONFIRMING_EDITORS.has(item.id) && url.host === `${item.id}.artcraft.invalid`,
  )?.web;
  const id = catalogFrame(url, release ?? app, origin)?.id;
  // The team builds of FigCraft and PhotoCraft wait for the save window themselves. NoteCraft keeps
  // its notes in its own storage, so its downloads are only copies.
  if (!id || SELF_MANAGED_SAVE_EDITORS.has(id)) return "";
  return `<script>(${installSaveResult.toString()})(${JSON.stringify(id)},${CONFIRMING_EDITORS.has(id)});</script>`;
}
