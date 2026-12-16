import type { WebContents } from "electron";
import type { EditorContent } from "@t3tools/contracts";

// Serialized once into a direct editor frame. All content travels as structured
// data on the port, never as script, clipboard writes or access to Electron.
function installDrawing(origin: string, url: string) {
  if (window.parent === window || location.href !== url) return;
  const ready = () => window.parent.postMessage({ channel: "excalidraw:ready" }, origin);
  let port: MessagePort | undefined;
  let target: string | null = null;
  let visible = false;
  const board = () => document.querySelector<HTMLElement>(".excalidraw");
  const available = () =>
    visible && !document.hidden && location.href === url && !!board()?.querySelector("canvas");
  let previewReady: (probe?: boolean) => void = () => {};
  const refresh = () => {
    previewReady();
    // @effect-diagnostics-next-line cryptoRandomUUID:off -- Serialized guest code runs in an isolated browser frame without Effect.
    target = available() ? crypto.randomUUID() : null;
    port?.postMessage({ type: "canvas", target });
  };

  type SceneElement = {
    x: number;
    y: number;
    width: number;
    height: number;
    angle: number;
    startBinding?: { elementId: string } | null;
    endBinding?: { elementId: string } | null;
    points?: readonly (readonly [number, number])[];
    fileId?: string | null;
    type?: string;
    status?: string;
    customData?: { drawingBatch?: string } | undefined;
  };
  let batchTag: string | undefined;

  function restoreBoundPoints(item: SceneElement): SceneElement {
    const { points } = item;
    if (
      url === "https://excalidraw.com/" ||
      !item.startBinding ||
      !item.endBinding ||
      points?.length !== 2
    )
      return item;
    // Managed paste insets both endpoints by half a pixel after computing
    // binding gaps. Restore the original span so Redo doesn't stretch the line.
    const [start, end] = points;
    if (!start || !end || !start.every((n) => n === 0 || Math.abs(n) === 0.5)) return item;
    return {
      ...item,
      points: [
        [0, 0],
        [end[0] + start[0], end[1] + start[1]],
      ],
    };
  }

  function bounds(element: SceneElement) {
    const { x, y, width, height, angle, points } = element;
    let left = x,
      right = x + width,
      top = y,
      bottom = y + height;
    if (points?.length) {
      right = left;
      bottom = top;
      for (const [dx, dy] of points) {
        left = Math.min(left, x + dx);
        right = Math.max(right, x + dx);
        top = Math.min(top, y + dy);
        bottom = Math.max(bottom, y + dy);
      }
    }
    if (!angle) return { left, right, top, bottom };
    const cx = (left + right) / 2,
      cy = (top + bottom) / 2;
    const cos = Math.abs(Math.cos(angle)),
      sin = Math.abs(Math.sin(angle));
    const rx = (right - cx) * cos + (bottom - cy) * sin;
    const ry = (right - cx) * sin + (bottom - cy) * cos;
    return { left: cx - rx, right: cx + rx, top: cy - ry, bottom: cy + ry };
  }

  function connectBoard(root: HTMLElement) {
    // Both editors lack a public integration API. Only adapt the component owning this board.
    type Position = { x: number; y: number };
    type Shortcut = { keyTest?: (event: KeyboardEvent, ...args: unknown[]) => boolean };
    type Editor = {
      onChangeEmitter?: { once?(callback: () => void): void };
      actionManager?: { actions?: Record<string, Shortcut> };
      setToast?(toast: { message: string }): void;
      excalidrawContainerRef: { current: HTMLElement };
      files?: Record<string, unknown>;
      state: {
        isLoading?: boolean;
        newElement?: unknown;
        multiElement?: unknown;
        editingTextElement?: unknown;
        editingLinearElement?: unknown;
        selectedElementsAreBeingDragged?: boolean;
        isResizing?: boolean;
        isRotating?: boolean;
        zoom: { value: number };
        scrollX: number;
        scrollY: number;
        offsetLeft: number;
        offsetTop: number;
      };
      scene: {
        getSelectedElements(state: unknown): Position[];
        getNonDeletedElements(): SceneElement[];
        onUpdate?(callback: () => void): void;
      };
      addElementsFromPasteOrLibrary?(options: {
        elements: SceneElement[];
        files?: Record<string, unknown>;
        fitToContent?: boolean;
        retainSeed?: boolean;
        position: "cursor" | "center" | { clientX: number; clientY: number };
      }): void;
      store: { scheduleCapture?(): void; shouldCaptureIncrement?(): void };
    };
    const key = Object.keys(root).find((name) => name.startsWith("__reactFiber$"));
    if (!key) return;
    const fiber = Reflect.get(root, key) as { return?: { stateNode?: Editor } };
    const editor = fiber?.return?.stateNode;
    if (editor?.excalidrawContainerRef?.current !== root) return;
    let announced = false;
    previewReady = (probe) => {
      // The frame can finish loading before the shell attaches its listener.
      if (probe) announced = false;
      if (announced || !available() || !editor.state || editor.state.isLoading || board() !== root)
        return;
      announced = true;
      window.parent.postMessage({ channel: "excalidraw:preview-ready" }, origin);
    };
    // The last scene update precedes the React commit that clears isLoading.
    // A staged frame gets no user input to trigger another readiness check.
    if (editor.state?.isLoading) editor.onChangeEmitter?.once?.(() => previewReady());
    // Compare in the guest so no drawing data leaves this origin. The pinned
    // editor debounces its saves and clears the last point of linear elements.
    // Check and reload in one turn, never from an earlier snapshot in the shell.
    if (url !== "https://excalidraw.com/") {
      let retry: number | undefined;
      let navigating = false;
      const cancel = () => {
        if (retry !== undefined) window.clearTimeout(retry);
        retry = undefined;
      };
      const reload = (deadline: number, expected?: string) => {
        retry = undefined;
        if (navigating || performance.now() >= deadline || !available() || board() !== root) return;
        const state = editor.state;
        if (state.isLoading) return;
        if (
          state.newElement ||
          state.multiElement ||
          state.editingTextElement ||
          state.editingLinearElement ||
          state.selectedElementsAreBeingDragged ||
          state.isResizing ||
          state.isRotating ||
          document.querySelector(
            ".Modal, .excalidraw-wysiwyg, [contenteditable=true]:focus, textarea:focus, input:focus",
          )
        ) {
          // Give an in-progress edit time to finish. A new interaction while
          // waiting for an earlier save invalidates that snapshot.
          if (expected === undefined) retry = window.setTimeout(() => reload(deadline), 400);
          return;
        }
        try {
          const elements = editor.scene.getNonDeletedElements();
          if (elements.some((item) => item.fileId && item.status !== "saved")) return;
          const persisted = localStorage.getItem("excalidraw") ?? "[]";
          const live = elements.map((item) =>
            item.type === "arrow" || item.type === "line"
              ? { ...item, lastCommittedPoint: null }
              : item,
          );
          const snapshot = JSON.stringify(live);
          if (expected !== undefined && snapshot !== expected) return;
          if (snapshot !== persisted) {
            // LocalData saves 300 ms after an edit, including a website copy.
            // Give that exact scene one chance to reach storage.
            if (expected === undefined)
              retry = window.setTimeout(() => reload(deadline, snapshot), 500);
            return;
          }
          // A reload sends the board's own URL as referrer, which Excalidraw
          // rejects as recursive embedding. Match the shell iframe's policy.
          const link = document.createElement("a");
          link.href = url;
          link.referrerPolicy = "no-referrer";
          link.rel = "noreferrer";
          link.target = "_self";
          navigating = true;
          link.click();
        } catch {
          // Storage or the scene may be unavailable. Keep the live editor.
        }
      };
      window.addEventListener("pagehide", cancel);
      window.addEventListener("message", (event) => {
        if (event.source !== window.parent || event.origin !== origin) return;
        if (event.data?.channel === "excalidraw:cancel-reload") return cancel();
        if (event.data?.channel !== "excalidraw:reload-saved") return;
        cancel();
        reload(performance.now() + 6000);
      });
    }
    // A file picker can finish after the last trusted input, in the same frame.
    // Both editions replace the scene array on load, even for files with identical IDs.
    if (typeof editor.scene?.getNonDeletedElements === "function") {
      let elements = editor.scene.getNonDeletedElements();
      editor.scene.onUpdate?.(() => {
        previewReady();
        const next = editor.scene.getNonDeletedElements();
        if (next === elements) return;
        elements = next;
        if (target) refresh();
      });
    }
    // Native paste centers the entire batch at the cursor. Override only our
    // tagged inserts, after text measurement and before the single history entry.
    const insert = editor.addElementsFromPasteOrLibrary;
    if (typeof insert === "function" && typeof editor.scene?.getNonDeletedElements === "function") {
      // @effect-diagnostics-next-line cryptoRandomUUID:off -- Marker local to the serialized editor frame.
      const tag = crypto.randomUUID();
      batchTag = tag;
      editor.addElementsFromPasteOrLibrary = (options) => {
        const first = options.elements[0];
        if (!first || first.customData?.drawingBatch !== tag) return insert.call(editor, options);
        const elements = [{ ...first, customData: undefined }, ...options.elements.slice(1)].map(
          restoreBoundPoints,
        );
        const existing = editor.scene.getNonDeletedElements();
        if (!existing.length) return insert.call(editor, { ...options, elements });
        const batch = elements.map(bounds);
        const left = Math.min(...batch.map((b) => b.left));
        const top = Math.min(...batch.map((b) => b.top));
        const right = Math.max(...batch.map((b) => b.right));
        const bottom = Math.max(...batch.map((b) => b.bottom));
        let ceiling = Infinity;
        let overlaps = false;
        for (const item of existing) {
          const box = bounds(item);
          ceiling = Math.min(ceiling, box.top);
          if (left < box.right && right > box.left && top < box.bottom && bottom > box.top)
            overlaps = true;
        }
        const { zoom, scrollX, scrollY, offsetLeft, offsetTop } = editor.state;
        const x = (left + right) / 2;
        const y = (top + bottom) / 2 + (overlaps ? ceiling - bottom - 32 : 0);
        return insert.call(editor, {
          ...options,
          elements,
          position: {
            clientX: (x + scrollX) * zoom.value + offsetLeft,
            clientY: (y + scrollY) * zoom.value + offsetTop,
          },
        });
      };
    }
    // On Mac both bracket actions match Cmd+Option and the editor cancels
    // ambiguous shortcuts. Keep the editor's own selection, lock and undo logic.
    const actions = editor.actionManager?.actions;
    if (actions && !Object.isFrozen(actions)) {
      for (const [one, all] of [
        ["sendBackward", "sendToBack"],
        ["bringForward", "bringToFront"],
      ] as const) {
        const action = actions[one];
        const step = action?.keyTest;
        const stack = actions[all]?.keyTest;
        if (typeof step !== "function" || typeof stack !== "function") continue;
        actions[one] = {
          ...action,
          keyTest: (event, ...args) =>
            step(event, ...args) && !(event.metaKey && event.altKey && stack(event, ...args)),
        };
      }
    }

    window.addEventListener("agentNative.imageExport", (event) => {
      const { format, state } = (event as CustomEvent).detail ?? {};
      if ((format !== "PNG" && format !== "SVG") || board() !== root || !available()) return;
      if (state === "completed") editor.setToast?.({ message: format + " saved." });
      if (state === "cancelled") editor.setToast?.({ message: format + " export canceled." });
      if (state === "interrupted")
        editor.setToast?.({ message: "Couldn't save " + format + ". Try again." });
    });

    // Only the shell can initiate a one-way copy from the retained website frame.
    window.addEventListener("message", (event) => {
      const reply = event.ports?.[0];
      if (
        event.source !== window.parent ||
        event.origin !== origin ||
        event.data?.channel !== "excalidraw:preview" ||
        !reply ||
        location.href !== url ||
        board() !== root
      )
        return;
      const respond = (result: boolean | string) => reply.postMessage(result, []);
      try {
        if (editor.state.isLoading || document.querySelector(".Modal, .excalidraw-wysiwyg"))
          return respond(false);
        const elements = editor.scene.getNonDeletedElements();
        if (url === "https://excalidraw.com/") {
          if (event.data.action === "empty") return respond(elements.length ? "occupied" : true);
          if (event.data.action !== "read" || !elements.length) return respond(false);
          const files = new Map<string, unknown>();
          for (const { fileId } of elements) {
            if (!fileId) continue;
            const file = editor.files?.[fileId];
            if (!file) return respond(false);
            files.set(fileId, file);
          }
          respond(JSON.stringify({ elements, files: Object.fromEntries(files) }));
          return;
        }
        if (!available() || typeof insert !== "function") return respond(false);
        if (event.data.action === "empty") return respond(elements.length ? "occupied" : true);
        if (event.data.action !== "insert") return respond(false);
        const drawing = JSON.parse(event.data.drawing);
        if (!Array.isArray(drawing?.elements) || !drawing.elements.length) return respond(false);
        // The user may have drawn while deciding. Check and insert in one synchronous turn.
        if (editor.scene.getNonDeletedElements().length) return respond("occupied");
        insert.call(editor, {
          elements: drawing.elements,
          files: drawing.files,
          position: "center",
          fitToContent: true,
          retainSeed: true,
        });
        respond(editor.scene.getNonDeletedElements().length > 0);
      } catch {
        respond(false);
      } finally {
        reply.close();
      }
    });

    if (url !== "https://excalidraw.com/") return;
    const capture = editor.store?.scheduleCapture ?? editor.store?.shouldCaptureIncrement;
    if (typeof capture !== "function" || typeof editor.scene?.getSelectedElements !== "function")
      return;

    const focused = (event: KeyboardEvent) =>
      event.isTrusted &&
      event.target === root &&
      document.activeElement === root &&
      available() &&
      !document.querySelector(".Modal, .excalidraw-wysiwyg");
    const arrow = /^Arrow(Left|Right|Up|Down)$/;
    let moved: (() => boolean) | undefined;
    const begin = (event: KeyboardEvent) => {
      if (!arrow.test(event.key) || !focused(event) || (event.repeat && moved)) return;
      moved = undefined;
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;

      // Both builds move selected elements in place and prevent default on document keydown.
      const selected = editor.scene.getSelectedElements(editor.state);
      if (!Array.isArray(selected) || !selected.length) return;
      const before = selected.map((item) => ({ item, x: item.x, y: item.y }));
      moved = () =>
        event.defaultPrevented && before.some(({ item, x, y }) => item.x !== x || item.y !== y);
    };
    // Schedule once before Excalidraw's document keyup finalizes arrow bindings.
    const finish = (event: KeyboardEvent) => {
      if (!event.isTrusted || !arrow.test(event.key)) return;
      if (focused(event) && moved?.()) capture.call(editor.store);
      moved = undefined;
    };
    root.addEventListener("keydown", begin, { passive: true });
    root.addEventListener("keyup", finish, { passive: true });
    root.addEventListener("blur", () => {
      moved = undefined;
    });
  }

  function aimAtBoard() {
    const root = board();
    if (!root || document.querySelector(".Modal, .excalidraw-wysiwyg")) return;
    const clientY = innerHeight * 0.74;
    let clientX = innerWidth / 2;
    let canvas = document.elementFromPoint(clientX, clientY);
    // The empty board can put the welcome menu over the paste point.
    if (!(canvas instanceof HTMLCanvasElement) && canvas?.closest(".welcome-screen-center")) {
      for (const x of [innerWidth / 4, (innerWidth * 3) / 4]) {
        clientX = x;
        canvas = document.elementFromPoint(x, clientY);
        if (canvas instanceof HTMLCanvasElement) break;
      }
    }
    if (!(canvas instanceof HTMLCanvasElement) || !root.contains(canvas)) return;
    root.focus({ preventScroll: true });
    canvas.dispatchEvent(
      new PointerEvent("pointermove", { clientX, clientY, bubbles: true, pointerType: "mouse" }),
    );
    return canvas;
  }

  type Batch = (typeof EditorContent.Type)["elements"];
  type Item = Batch[number];

  // Use only relationships within the requested batch. Excalidraw remaps these
  // temporary ids and creates both sides of each binding in the same paste.
  function drawingElements(elements: Batch) {
    const nodes = elements.filter((e) => e.type === "rectangle" || e.type === "ellipse");
    const connections = new Map<Item, { start: { id: string }; end: { id: string } }>();
    const ids = new Map<Item, string>();
    const reference = (node: Item) => {
      const id = "node-" + nodes.indexOf(node);
      ids.set(node, id);
      return { id };
    };
    const endpoint = (x: number, y: number) => {
      // Arrows often stop short of their shapes. A shape within the arrowhead gap
      // wins; otherwise reach as far as dragging an arrow onto that shape would
      // bind. Either way, never snap through a shape or choose between two.
      for (const drag of [false, true]) {
        const nearby = nodes.filter((node) => {
          const gap = drag ? Math.max(16, Math.min(node.width / 4, node.height / 4, 32)) : 12;
          const rx = node.width / 2;
          const ry = node.height / 2;
          const dx = Math.abs(x - node.x - rx);
          const dy = Math.abs(y - node.y - ry);
          if (node.type === "ellipse")
            return (
              Math.hypot(dx / rx, dy / ry) >= 1 && Math.hypot(dx / (rx + gap), dy / (ry + gap)) <= 1
            );
          return (
            (dx >= rx || dy >= ry) && Math.hypot(Math.max(0, dx - rx), Math.max(0, dy - ry)) <= gap
          );
        });
        if (nearby.length) return nearby.length === 1 ? nearby[0] : undefined;
      }
    };
    for (const item of elements) {
      if (item.type !== "arrow") continue;
      const start = endpoint(item.x, item.y);
      const end = endpoint(item.x + item.width, item.y + item.height);
      if (!start || !end || start === end) continue;
      connections.set(item, { start: reference(start), end: reference(end) });
    }

    const labels = new Map<Item, Item>();
    const bound = new Set<Item>();
    const contains = (node: Item, text: Item) =>
      text.x >= node.x &&
      text.y >= node.y &&
      text.x + text.width <= node.x + node.width &&
      text.y + text.height <= node.y + node.height;
    for (const node of ids.keys()) {
      const candidates = elements.filter((e) => e.type === "text" && contains(node, e));
      const label = candidates[0];
      if (
        candidates.length !== 1 ||
        !label ||
        nodes.some((other) => other !== node && contains(other, label))
      )
        continue;
      // Native labels are centered. Leave annotations away from the center in place.
      const cx = node.x + node.width / 2;
      const cy = node.y + node.height / 2;
      if (cx < label.x || cx > label.x + label.width || cy < label.y || cy > label.y + label.height)
        continue;
      labels.set(node, label);
      bound.add(label);
    }

    const textStyle = ({ text, height, color }: Item) => ({
      text,
      strokeColor: color,
      fontSize: Math.max(
        8,
        Math.min(256, Math.round(height / 1.25 / (text?.split("\n").length ?? 1))),
      ),
    });
    return elements
      .filter((element) => !bound.has(element))
      .map((element, index) => {
        const { type, x, y, color, width, height } = element;
        const base = {
          type,
          x,
          y,
          strokeColor: color,
          ...(index === 0 && batchTag ? { customData: { drawingBatch: batchTag } } : {}),
        };
        if (type === "arrow") {
          return {
            ...base,
            ...connections.get(element),
            endArrowhead: "arrow",
            points: [
              [0, 0],
              [width, height],
            ],
          };
        }
        if (type === "text") return { ...base, ...textStyle(element) };
        const label = labels.get(element);
        return {
          ...base,
          id: ids.get(element),
          width,
          height,
          backgroundColor: color,
          fillStyle: "solid",
          label: label && textStyle(label),
        };
      });
  }

  function create(elements: Batch) {
    const canvas = aimAtBoard();
    if (!canvas) return;
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      JSON.stringify({
        type: "excalidraw-api/clipboard",
        elements: drawingElements(elements),
      }),
    );
    const paste = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    canvas.dispatchEvent(paste);
    return paste;
  }

  // Native paste looks up the last pointer position, even for a keyboard shortcut.
  window.addEventListener(
    "paste",
    (event) => {
      const root = board();
      if (
        event.defaultPrevented ||
        !available() ||
        !root ||
        document.activeElement !== root ||
        !root.querySelector(".welcome-screen-center:hover")
      )
        return;
      aimAtBoard();
    },
    true,
  );

  // The sandbox blocks new windows. Keep drawing state and library callback parameters
  // inside the frame. The shell decides which destinations it can open externally.
  window.addEventListener("click", (event) => {
    if (!port || !event.isTrusted || event.defaultPrevented || !available()) return;
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (
      target &&
      (button?.matches('[data-testid="paste"]') ||
        button
          ?.querySelector(".context-menu-item__shortcut")
          ?.textContent?.match(/^(Cmd|Ctrl)\+V$/i))
    ) {
      port.postMessage({ type: "paste", target });
      return;
    }
    const link = event.target instanceof Element ? event.target.closest("a[target]") : null;
    if (
      link instanceof HTMLAnchorElement &&
      !link.hasAttribute("download") &&
      link.protocol === "https:" &&
      (link.hostname.endsWith(".excalidraw.com") ||
        ["github.com", "x.com", "discord.gg"].includes(link.hostname)) &&
      (link.target === "_blank" || link.target === "_excalidraw_libraries")
    ) {
      event.preventDefault();
      port.postMessage({ type: "openLink", url: link.origin + link.pathname });
    }
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== origin) return;
    if (event.data?.channel === "excalidraw:preview-probe") return previewReady(true);
    if (event.data?.channel === "excalidraw:probe") return ready();
    if (event.data?.channel !== "agent-native:editor" || !event.ports[0]) return;
    port?.close();
    const connection = event.ports[0];
    port = connection;
    connection.onmessage = ({ data }) => {
      if (data?.type !== "createContent" || port !== connection) return;
      const result = (ok: boolean) =>
        connection.postMessage({ type: "editResult", id: data.id, ok }, []);
      // @effect-diagnostics-next-line globalDate:off -- The host and isolated frame compare wall-clock expiry.
      if (!target || data.target !== target || !(Date.now() < data.expires) || !available())
        return result(false);
      target = null;
      const paste = create(data.elements);
      // Excalidraw prevents the default only after its asynchronous native paste.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const applied = paste?.defaultPrevented === true && available();
          if (applied)
            board()?.dispatchEvent(
              new KeyboardEvent("keydown", {
                // Fit the result together with the artwork it was placed around.
                key: "!",
                code: "Digit1",
                shiftKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
          result(applied);
          refresh();
        }),
      );
    };
    refresh();
  });
  const root = board();
  if (root?.querySelector("canvas")) {
    connectBoard(root);
  } else {
    const mounted = new MutationObserver(() => {
      const current = board();
      if (!current?.querySelector("canvas")) return;
      mounted.disconnect();
      connectBoard(current);
      refresh();
    });
    mounted.observe(document.body, { subtree: true, childList: true });
  }
  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting === true;
    refresh();
  }).observe(document.documentElement);
  // Opening a file can replace a board without changing the frame URL.
  for (const event of [
    "pointerdown",
    "keydown",
    "change",
    "drop",
    "paste",
    "storage",
    "hashchange",
    "visibilitychange",
  ]) {
    window.addEventListener(
      event,
      (e) => {
        if (e.isTrusted) refresh();
      },
      true,
    );
  }
  ready();
}

export function isDrawingUrl(origin: string, url: string) {
  return (
    url === "https://excalidraw.com/" ||
    url === new URL(origin).protocol + "//excalidraw.artcraft.invalid/"
  );
}

// Read transient user activation from the shell and recheck focus after the async boundary.
export async function allowDrawingCopy(contents: WebContents, url: string) {
  const frame = contents.focusedFrame;
  if (!frame || frame.parent !== contents.mainFrame || frame.url !== url || !contents.isFocused())
    return false;
  const active = await contents.mainFrame.executeJavaScript("navigator.userActivation.isActive");
  return (
    active === true &&
    !contents.isDestroyed() &&
    contents.isFocused() &&
    contents.focusedFrame === frame &&
    frame.url === url
  );
}

export function excalidrawGuestScript(origin: string, url: string) {
  if (!isDrawingUrl(origin, url)) return;
  return `(${installDrawing.toString()})(${JSON.stringify(origin)},${JSON.stringify(url)})`;
}
