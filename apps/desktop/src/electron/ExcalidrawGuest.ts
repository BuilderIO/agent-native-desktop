import type { WebContents } from "electron";
import type { EditorContent, EditorSceneUpdate } from "@t3tools/contracts/agentNativeApps";

// Serialized once into a direct editor frame. All content travels as structured
// data on the port, never as script, clipboard writes or access to Electron.
function installDrawing(origin: string, url: string) {
  if (window.parent === window || location.href !== url) return;
  const ready = () => window.parent.postMessage({ channel: "excalidraw:ready" }, origin);
  let port: MessagePort | undefined;
  let target: string | null = null;
  // The unspent target and the exact drawing it was minted for.
  let issued: { target: string; elements: unknown; revision: string; root: unknown } | undefined;
  // Dragging, nudging and typing change elements in place, so the array alone doesn't show them.
  const revisionOf = (elements?: SceneElement[]) =>
    elements?.map((item) => `${item.id}:${item.version}:${item.versionNonce}`).join() ?? "";
  let visible = false;
  const board = () => document.querySelector<HTMLElement>(".excalidraw");
  const available = () =>
    visible && !document.hidden && location.href === url && !!board()?.querySelector("canvas");
  let previewReady: (probe?: boolean) => void = () => {};
  let syncSelection: (force?: boolean) => void = () => {};
  const hash = (text: string) => {
    let value = 0;
    for (const char of text) value = (Math.imul(value, 31) + char.charCodeAt(0)) | 0;
    return (value >>> 0).toString(16);
  };
  const refresh = () => {
    previewReady();
    if (available()) {
      const elements = readScene?.();
      const root = board();
      const revision = revisionOf(elements);
      // A click, a key or a return to the same drawing keeps its target. An edit or an opened
      // file replaces the array or changes an element's version, so those mint a new one.
      if (
        !issued ||
        !elements ||
        issued.elements !== elements ||
        issued.revision !== revision ||
        issued.root !== root
      )
        // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Serialized guest code runs in an isolated browser frame without Effect.
        issued = { target: crypto.randomUUID(), elements, revision, root };
      target = issued.target;
    } else target = null;
    anchors = target && readScene ? uniqueAnchors(readScene()) : undefined;
    // Which elements the board holds, so a reload of the same drawing can be told from another.
    const ids = target && readScene ? readScene().map((item) => item.id) : undefined;
    const fingerprint = ids && ids.length + ":" + hash(ids.join(","));
    // The same elements can still have been moved or restyled since.
    const revision = ids && hash(revisionOf(readScene?.()));
    port?.postMessage({
      type: "canvas",
      target,
      codeWindow: !!codeWindowApi(),
      fingerprint,
      revision,
    });
    syncSelection();
  };

  type SceneElement = {
    id: string;
    version: number;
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
    text?: string;
    containerId?: string | null;
    boundElements?: readonly { id: string; type: string }[] | null;
    status?: string;
    strokeColor?: string;
    backgroundColor?: string;
    originalText?: string;
    locked?: boolean;
    fontSize?: number;
    fontFamily?: number;
    lineHeight?: number;
    textAlign?: string;
    verticalAlign?: string;
    versionNonce?: number;
    updated?: number;
    customData?: ({ drawingBatch?: string } & Record<string, unknown>) | undefined;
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

  const fonts: Record<number, string> = {
    1: "Virgil",
    2: "Helvetica",
    3: "Cascadia",
    5: "Excalifont",
    6: "Nunito",
    7: "Lilita One",
    8: "Comic Shanns",
    9: "Liberation Sans",
  };
  let pen: { font: string; measureText(text: string): { width: number } } | null | undefined;
  const measure = (line: string, item: SceneElement) => {
    const size = item.fontSize ?? 20;
    pen ??=
      typeof document.createElement === "function"
        ? document.createElement("canvas").getContext?.("2d")
        : null;
    if (!pen) return line.length * size * 0.6;
    pen.font = `${size}px "${fonts[item.fontFamily ?? 5] ?? "Excalifont"}", Xiaolai, "Segoe UI Emoji", sans-serif`;
    return pen.measureText(line).width;
  };

  // Greedy whole-word wrap: explicit line breaks stay, a word is never split. Null when a single
  // word is wider than the room, so the caller can shrink the font instead.
  function wrapWords(source: string, item: SceneElement, max: number) {
    const lines: string[] = [];
    for (const paragraph of source.split("\n")) {
      let current = "";
      for (const word of paragraph.split(" ")) {
        if (measure(word, item) > max) return null;
        const joined = current ? current + " " + word : word;
        if (current && measure(joined, item) > max) {
          lines.push(current);
          current = word;
        } else current = joined;
      }
      lines.push(current);
    }
    return lines;
  }

  // A card is one filled rectangle holding one multi-line text inset inside it. If a measured line
  // runs past the right edge, widen the card; if a neighbour is in the way, reflow the text on word
  // boundaries inside the card instead, shrinking the font only for a word that cannot fit. The
  // surroundings never move. Anything ambiguous, bound or crowded is left exactly as sent.
  function fitCardText(batch: SceneElement[], scene: SceneElement[]) {
    const changed = new Map<SceneElement, SceneElement>();
    const filled = batch.filter(
      (e) => e.type === "rectangle" && e.backgroundColor && e.backgroundColor !== "transparent",
    );
    const inside = (e: SceneElement, card: SceneElement) =>
      e.x >= card.x && e.x < card.x + card.width && e.y >= card.y && e.y < card.y + card.height;
    for (const text of batch) {
      const source = text.originalText ?? text.text ?? "";
      if (text.type !== "text" || text.containerId || !source.includes("\n")) continue;
      const cards = filled.filter(
        (card) => inside(text, card) && text.y + text.height <= card.y + card.height,
      );
      const card = cards[0];
      if (!card || cards.length > 1 || card.boundElements?.length) continue;
      if (batch.some((e) => e !== text && e.type === "text" && inside(e, card))) continue;
      const inset = Math.max(text.x - card.x, 8);
      const longest = Math.max(...source.split("\n").map((line) => measure(line, text)));
      if (text.x + longest + inset <= card.x + card.width) continue;
      const free = (box: Box, was: Box) =>
        ![...batch, ...scene].some(
          (e) => e !== card && e !== text && overlaps(box, bounds(e)) && !overlaps(was, bounds(e)),
        );
      const was = bounds(card);
      const wider = { ...card, width: text.x + longest + inset - card.x };
      if (free(bounds(wider), was)) {
        changed.set(card, wider);
        continue;
      }
      if (text.textAlign && text.textAlign !== "left") continue;
      const inner = card.width - (text.x - card.x) - inset;
      const start = text.fontSize ?? 20;
      for (let size = start; size >= Math.max(12, Math.round(start * 0.6)); size--) {
        const sized = { ...text, fontSize: size };
        const lines = wrapWords(source, sized, inner);
        if (!lines) continue;
        const height = lines.length * size * (text.lineHeight ?? 1.25);
        const need = text.y + height + 8 - (card.y + card.height);
        const taller = need > 0 ? { ...card, height: card.height + need } : card;
        if (need > 0 && !free(bounds(taller), was)) continue;
        const joined = lines.join("\n");
        changed.set(text, {
          ...text,
          fontSize: size,
          text: joined,
          originalText: joined,
          width: Math.max(...lines.map((line) => measure(line, sized)), 1),
          height,
        });
        if (taller !== card) changed.set(card, taller);
        break;
      }
    }
    return batch.map((e) => changed.get(e) ?? e);
  }

  type Placement = NonNullable<typeof EditorContent.Type.placement>;
  type Box = ReturnType<typeof bounds>;
  let readScene: (() => SceneElement[]) | undefined;
  // Reads and edits of existing elements, set once the board's editor is found.
  let sceneApi:
    | {
        read(): { available: true; background?: string | undefined; elements: object[] };
        update(changes: EditorSceneUpdate[]): boolean;
        // True while the person is typing in one of these elements or in a label inside one:
        // Excalidraw's open text editor writes its own text back when it closes.
        editing(ids: string[]): boolean;
        // True while the person is dragging, resizing, rotating or drawing a new shape.
        moving(): boolean;
        background(color: string): boolean;
      }
    | undefined;
  const textControls = {
    fontSize: "changeFontSize",
    textAlign: "changeTextAlign",
    verticalAlign: "changeVerticalAlign",
  } as const;
  const controlKeys = Object.keys(textControls) as (keyof typeof textControls)[];
  const hasTextControl = (change: EditorSceneUpdate) =>
    controlKeys.some((key) => change[key] !== undefined);
  let anchors: ReturnType<typeof uniqueAnchors> | undefined;
  type Anchor = Box & { id: string; version: number };
  type RelativeInsert = {
    tag: string;
    pinned: Anchor;
    placement: Placement;
    verify?: () => boolean;
  };
  let pending: RelativeInsert | undefined;
  let creatingCodeWindow = false;

  // Only the frame knows scene coordinates. Pin the unique references to the
  // target so an in-place edit while the approval is open can't retarget it.
  function uniqueAnchors(scene: SceneElement[]) {
    const result = new Map<string, Anchor | null>();
    for (const item of scene) {
      const { type, id, version } = item;
      if (type !== "arrow" && type !== "rectangle" && type !== "ellipse") continue;
      result.set(type, result.has(type) ? null : { id, version, ...bounds(item) });
    }
    return result;
  }

  function matches(pinned: Anchor, current: Anchor | null | undefined) {
    return (
      !!current &&
      pinned.id === current.id &&
      pinned.version === current.version &&
      pinned.left === current.left &&
      pinned.right === current.right &&
      pinned.top === current.top &&
      pinned.bottom === current.bottom
    );
  }

  function batchBounds(elements: SceneElement[]) {
    const boxes = elements.map(bounds);
    return {
      left: Math.min(...boxes.map((b) => b.left)),
      right: Math.max(...boxes.map((b) => b.right)),
      top: Math.min(...boxes.map((b) => b.top)),
      bottom: Math.max(...boxes.map((b) => b.bottom)),
    };
  }

  function overlaps(a: Box, b: Box) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  // Project blockers onto the requested axis. Walk outward only, keeping
  // the other coordinate aligned with the anchor, even across several gaps.
  function relativeCenter(batch: Box, anchor: Box, side: Placement["side"], scene: SceneElement[]) {
    const vertical = side === "above" || side === "below";
    const sign = side === "above" || side === "left" ? -1 : 1;
    const near = vertical ? "top" : "left",
      far = vertical ? "bottom" : "right";
    const low = vertical ? "left" : "top",
      high = vertical ? "right" : "bottom";
    const mid = (anchor[low] + anchor[high]) / 2;
    const half = (batch[high] - batch[low]) / 2;
    const size = batch[far] - batch[near];
    const start = sign > 0 ? near : far,
      end = sign > 0 ? far : near;
    let distance = sign * anchor[end] + 32;
    const blockers = scene
      .map(bounds)
      .filter((b) => b[low] < mid + half && b[high] > mid - half)
      .sort((a, b) => sign * (a[start] - b[start]));
    for (const b of blockers) {
      if (sign * b[start] >= distance + size) break;
      if (sign * b[end] > distance) distance = sign * b[end] + 32;
    }
    const along = sign * (distance + size / 2);
    return vertical ? { x: mid, y: along } : { x: along, y: mid };
  }

  function connectBoard(root: HTMLElement) {
    // Both editors lack a public integration API. Only adapt the component owning this board.
    type Position = { x: number; y: number };
    type Shortcut = {
      keyTest?: (event: KeyboardEvent, ...args: unknown[]) => boolean;
      perform?(
        elements: SceneElement[],
        state: object,
        value: number | string,
        app: object,
      ): { elements?: SceneElement[] } | undefined;
    };
    type Editor = {
      onChangeEmitter?: { once?(callback: () => void): void; on?(callback: () => void): unknown };
      actionManager?: { actions?: Record<string, Shortcut> };
      setToast?(toast: { message: string }): void;
      excalidrawContainerRef: { current: HTMLElement };
      files?: Record<string, unknown>;
      state: {
        isLoading?: boolean;
        newElement?: unknown;
        multiElement?: unknown;
        editingTextElement?: { id?: string; containerId?: string | null } | null;
        editingLinearElement?: unknown;
        selectedElementsAreBeingDragged?: boolean;
        selectedElementIds?: Record<string, boolean>;
        isResizing?: boolean;
        isRotating?: boolean;
        zoom: { value: number };
        scrollX: number;
        scrollY: number;
        offsetLeft: number;
        offsetTop: number;
        viewBackgroundColor?: string;
        width?: number;
        height?: number;
      };
      scrollToContent?(
        target: SceneElement[],
        options: { fitToViewport?: boolean; viewportZoomFactor?: number; maxZoom?: number },
      ): void;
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
      updateScene?(options: {
        elements?: SceneElement[];
        appState?: { viewBackgroundColor: string };
        captureUpdate?: string;
        commitToHistory?: boolean;
      }): void;
    };
    const key = Object.keys(root).find((name) => name.startsWith("__reactFiber$"));
    if (!key) return;
    const fiber = Reflect.get(root, key) as { return?: { stateNode?: Editor } };
    const editor = fiber?.return?.stateNode;
    if (editor?.excalidrawContainerRef?.current !== root) return;
    if (
      typeof editor.updateScene === "function" &&
      typeof editor.scene?.getNonDeletedElements === "function"
    ) {
      // Excalidraw's own updateScene is the public way to change a scene: it re-renders and
      // records one history entry (Undo) for the whole call. `commitToHistory` is the older name.
      const commit = (options: Parameters<NonNullable<Editor["updateScene"]>>[0]) =>
        editor.updateScene?.({ ...options, captureUpdate: "IMMEDIATELY", commitToHistory: true });
      const clean = (value: unknown) => {
        try {
          return JSON.parse(JSON.stringify(value ?? null));
        } catch {
          return null;
        }
      };
      // Rewritten text gets the layout a native edit gives it: measured in the editor's font,
      // wrapped to its shape, which grows to fit (Excalidraw 0.18 bound-text geometry).
      const pad = 5;
      const wrap = (text: string, item: SceneElement, max: number) =>
        text.split("\n").flatMap((line) => {
          const lines: string[] = [];
          let current = "";
          for (const word of line.split(" ")) {
            const joined = current ? `${current} ${word}` : word;
            if (measure(joined, item) <= max) {
              current = joined;
              continue;
            }
            if (current) lines.push(current);
            current = "";
            // A word wider than the shape breaks between characters, as Excalidraw does.
            for (const char of word) {
              if (current && measure(current + char, item) > max) {
                lines.push(current);
                current = char;
              } else current += char;
            }
          }
          return [...lines, current];
        });
      const inner = (box: SceneElement, side: "width" | "height") =>
        (box.type === "ellipse"
          ? Math.round((box[side] / 2) * Math.SQRT2)
          : box.type === "diamond"
            ? Math.round(box[side] / 2)
            : box[side]) -
        pad * 2;
      const inset = (box: SceneElement, side: "width" | "height") =>
        pad +
        (box.type === "ellipse"
          ? (box[side] / 2) * (1 - Math.SQRT1_2)
          : box.type === "diamond"
            ? box[side] / 4
            : 0);
      const outerHeight = (height: number, type?: string) =>
        type === "ellipse"
          ? Math.round(((height + pad * 2) / Math.SQRT2) * 2)
          : type === "diamond"
            ? 2 * (height + pad * 2)
            : height + pad * 2;
      const stamp = (item: SceneElement, base: SceneElement): SceneElement => ({
        ...item,
        version: base.version + 1,
        // oxlint-disable-next-line effecttsgo/global-random -- Excalidraw expects a fresh nonce per change in its isolated frame.
        versionNonce: Math.floor(Math.random() * 2 ** 31),
        // oxlint-disable-next-line effecttsgo/global-date -- Element timestamps are wall-clock in the isolated frame.
        updated: Date.now(),
      });
      sceneApi = {
        moving: () =>
          !!(
            editor.state.selectedElementsAreBeingDragged ||
            editor.state.isResizing ||
            editor.state.isRotating ||
            editor.state.newElement
          ),
        editing: (ids) => {
          const open = editor.state.editingTextElement;
          return !!open && ids.some((id) => id === open.id || id === open.containerId);
        },
        read: () => ({
          available: true,
          background: editor.state.viewBackgroundColor,
          elements: editor.scene
            .getNonDeletedElements()
            .slice(0, 300)
            .map((item) => ({
              id: item.id,
              type: item.type,
              x: item.x,
              y: item.y,
              width: item.width,
              height: item.height,
              ...(item.text !== undefined && {
                // Same 10,000-character cap as an edit, so any text read whole can be rewritten whole.
                // The unwrapped text, so rewriting what was read adds no line breaks.
                text: (item.originalText ?? item.text).slice(0, 10000),
                textLength: (item.originalText ?? item.text).length,
                ...((item.originalText ?? item.text).length > 10000 && { textTruncated: true }),
              }),
              // A Code window is a rectangle plus a text element bound to it.
              ...(item.containerId && { containerId: item.containerId }),
              ...(item.boundElements?.length && {
                boundElements: item.boundElements.map((bound) => ({
                  id: bound.id,
                  type: bound.type,
                })),
              }),
              ...(item.type === "text" && {
                fontSize: item.fontSize,
                textAlign: item.textAlign,
                ...(item.containerId && { verticalAlign: item.verticalAlign }),
              }),
              strokeColor: item.strokeColor,
              backgroundColor: item.backgroundColor,
              ...(item.customData && { customData: clean(item.customData) }),
            })),
        }),
        update(requested) {
          const live = editor.scene.getNonDeletedElements();
          const byId = new Map(live.map((item) => [item.id, item]));
          const next = new Map<string, SceneElement>();
          // `find` swaps one exact passage of a text element for `text`, so a rename inside a Code
          // window keeps the rest of the snippet. A missing or repeated passage refuses the call.
          const changes: typeof requested = [];
          for (const request of requested) {
            if (request.find === undefined) {
              changes.push(request);
              continue;
            }
            const source = byId.get(request.id);
            const whole = source?.originalText ?? source?.text;
            if (source?.type !== "text" || whole === undefined || request.text === undefined)
              return false;
            const at = whole.indexOf(request.find);
            if (at < 0 || whole.indexOf(request.find, at + 1) >= 0) return false;
            const { find: _find, ...rest } = request;
            const text = whole.slice(0, at) + request.text + whole.slice(at + request.find.length);
            if (text.length > 10000) return false;
            changes.push({ ...rest, text });
          }
          for (const change of changes) {
            const item = byId.get(change.id);
            if (!item || next.has(change.id)) return false;
            if ((change.text !== undefined || hasTextControl(change)) && item.type !== "text")
              return false;
            if (hasTextControl(change)) {
              const parent = item.containerId ? byId.get(item.containerId) : undefined;
              if (
                item.locked ||
                parent?.locked ||
                (item.containerId && !parent) ||
                (change.verticalAlign !== undefined && (!parent || parent.type === "arrow"))
              )
                return false;
            }
            // Reads stop at 10,000 characters, so longer text cannot be rewritten without losing its end.
            if (change.text !== undefined && (item.originalText ?? item.text ?? "").length > 10000)
              return false;
            const changed = stamp(
              {
                ...item,
                ...(change.strokeColor !== undefined && { strokeColor: change.strokeColor }),
                ...(change.backgroundColor !== undefined && {
                  backgroundColor: change.backgroundColor,
                }),
                ...(change.customData !== undefined && {
                  customData: { ...item.customData, ...clean(change.customData) },
                }),
                ...(change.text !== undefined && { text: change.text, originalText: change.text }),
              },
              item,
            );
            next.set(change.id, changed);
          }
          // After every change is known, so a shape restyled in the same call keeps its new style.
          for (const change of changes) {
            const text = next.get(change.id);
            if (change.text === undefined || !text?.fontSize || hasTextControl(change)) continue;
            const lineHeight = text.fontSize * (text.lineHeight ?? 1.25);
            const box = text.containerId
              ? (next.get(text.containerId) ?? byId.get(text.containerId))
              : undefined;
            if (!text.containerId) {
              const lines = change.text.split("\n");
              text.width = Math.max(...lines.map((line) => measure(line, text)), 1);
              text.height = lines.length * lineHeight;
              continue;
            }
            // Arrow labels and shapes without geometry keep the previous behavior.
            if (!box || box.type === "arrow" || !(box.width > 0) || !(box.height > 0)) continue;
            const lines = wrap(change.text, text, Math.max(inner(box, "width"), 1));
            text.text = lines.join("\n");
            text.width = Math.max(...lines.map((line) => measure(line, text)), 1);
            text.height = lines.length * lineHeight;
            let shape = box;
            // Like a native edit, a box grows to fit its text and a box sized to its old text
            // shrinks to fit the new one; a box the person sized larger keeps its height.
            const before = byId.get(text.id);
            const fitted =
              !!before && Math.abs(box.height - outerHeight(before.height, box.type)) < 1;
            if (
              text.height > inner(box, "height") ||
              (fitted && outerHeight(text.height, box.type) < box.height)
            ) {
              const base = byId.get(box.id) ?? box;
              shape = {
                ...(next.get(box.id) ?? stamp(box, base)),
                height: outerHeight(text.height, box.type),
              };
              next.set(box.id, shape);
            }
            const spareX = inner(shape, "width") - text.width;
            const spareY = inner(shape, "height") - text.height;
            text.x =
              shape.x +
              inset(shape, "width") +
              (text.textAlign === "left" ? 0 : text.textAlign === "right" ? spareX : spareX / 2);
            text.y =
              shape.y +
              inset(shape, "height") +
              (text.verticalAlign === "top"
                ? 0
                : text.verticalAlign === "bottom"
                  ? spareY
                  : spareY / 2);
          }
          // Run the same actions as the text palette. They can resize containers and
          // move bound arrows in place, so stage them away from the live drawing.
          // Use the requested IDs, never a selection changed since the prompt.
          const styled = changes.filter(hasTextControl);
          if (styled.length) {
            let staged = structuredClone(live.map((item) => next.get(item.id) ?? item));
            for (const change of styled) {
              for (const key of controlKeys) {
                const value = change[key];
                if (value === undefined) continue;
                const action = editor.actionManager?.actions?.[textControls[key]];
                const map = new Map(staged.map((el) => [el.id, el]));
                const result = action?.perform?.(
                  staged,
                  {
                    ...editor.state,
                    selectedElementIds: { [change.id]: true },
                    editingTextElement: null,
                  },
                  value,
                  {
                    scene: {
                      getContainerElement: (el: SceneElement) =>
                        el.containerId ? map.get(el.containerId) : null,
                      getNonDeletedElementsMap: () => map,
                    },
                  },
                );
                if (result?.elements?.find((el) => el.id === change.id)?.[key] !== value)
                  return false;
                staged = result.elements;
              }
            }
            for (const item of staged) {
              if (item.version !== byId.get(item.id)?.version) next.set(item.id, item);
            }
          }
          // Deleted elements stay in the scene array so Undo and collaboration keep working.
          const all = (
            editor.scene as { getElementsIncludingDeleted?(): SceneElement[] }
          ).getElementsIncludingDeleted?.();
          const base = all ?? live;
          commit({ elements: base.map((item) => next.get(item.id) ?? item) });
          return true;
        },
        background(color) {
          commit({ appState: { viewBackgroundColor: color } });
          return true;
        },
      };
    }
    let announced = false;
    previewReady = (probe) => {
      // The frame can finish loading before the shell attaches its listener.
      if (probe) announced = false;
      if (announced || !available() || !editor.state || editor.state.isLoading || board() !== root)
        return;
      announced = true;
      window.parent.postMessage({ channel: "excalidraw:preview-ready" }, origin);
    };
    // Publish the selected shapes as inert metadata for the chat composer chip.
    let lastSelection: string | undefined;
    const clip = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);
    syncSelection = (force) => {
      const state = editor.state;
      if (
        !port ||
        !state ||
        state.selectedElementsAreBeingDragged ||
        state.isResizing ||
        state.isRotating ||
        state.newElement
      )
        return;
      const chosen = available() ? state.selectedElementIds : undefined;
      const all = chosen ? editor.scene.getNonDeletedElements() : [];
      const picked = all.filter((item) => chosen?.[item.id]);
      let item: object | null = null;
      if (picked.length) {
        const label = (el: SceneElement) =>
          clip(el.text ?? all.find((other) => other.containerId === el.id)?.text ?? "", 80);
        const left = Math.min(...picked.map((el) => Math.min(el.x, el.x + el.width)));
        const top = Math.min(...picked.map((el) => Math.min(el.y, el.y + el.height)));
        const right = Math.max(...picked.map((el) => Math.max(el.x, el.x + el.width)));
        const bottom = Math.max(...picked.map((el) => Math.max(el.y, el.y + el.height)));
        const ids = picked.map((el) => el.id).sort();
        const first = picked[0]!;
        const type = first.type ?? "element";
        const names: Record<string, string> = { freedraw: "Drawing", image: "Image" };
        const text = picked.map(label).filter(Boolean).join(" | ");
        item = {
          id: picked.length === 1 ? first.id : clip(picked.length + ":" + ids.join(","), 256),
          documentId: "board",
          kind: picked.length === 1 ? clip(type, 48) : "selection",
          title:
            picked.length === 1
              ? (names[type] ?? type.charAt(0).toUpperCase() + type.slice(1)) +
                (text ? " \u00b7 '" + clip(text, 40) + "'" : "")
              : picked.length + " selected elements",
          metadata: {
            count: picked.length,
            types: clip([...new Set(picked.map((el) => el.type ?? "element"))].join(","), 256),
            elementIds: clip(ids.join(","), 256),
            ...(picked.length === 1 &&
              first.type === "text" && {
                fontSize: first.fontSize,
                textAlign: first.textAlign,
                strokeColor: first.strokeColor,
                ...(first.containerId && { verticalAlign: first.verticalAlign }),
              }),
            ...(text && { text: clip(text, 256) }),
            bounds: [left, top, right - left, bottom - top].map(Math.round).join(","),
          },
        };
      }
      const encoded = JSON.stringify(item);
      if (!force && encoded === lastSelection) return;
      lastSelection = encoded;
      port.postMessage({ type: "selection", item }, []);
    };
    editor.onChangeEmitter?.on?.(() => syncSelection());
    syncSelection(true);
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
        if (navigating || performance.now() >= deadline || board() !== root) return;
        const state = editor.state;
        // A tab can be back on screen before the visibility observer reports it.
        if (!available() || state.isLoading) {
          retry = window.setTimeout(() => reload(deadline, expected), 400);
          return;
        }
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
          // Wait for an in-progress edit or focused field to finish, then give the
          // save a fresh window. A new interaction while waiting for an earlier
          // save invalidates that snapshot.
          if (expected === undefined)
            retry = window.setTimeout(() => reload(performance.now() + 6000), 400);
          return;
        }
        try {
          const elements = editor.scene.getNonDeletedElements();
          if (elements.some((item) => item.fileId && item.status !== "saved")) {
            retry = window.setTimeout(() => reload(deadline, expected), 500);
            return;
          }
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
            // Give that exact scene until the deadline to reach storage.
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
          window.parent.postMessage({ channel: "excalidraw:reload-started" }, origin);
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
      let settling = false;
      // Announce a new target once a drag, nudge or keystroke is over, not on every step of it.
      const settle = () => {
        if (target && available() && sceneApi?.moving()) return void window.setTimeout(settle, 100);
        settling = false;
        if (target && issued?.revision !== revisionOf(readScene?.())) refresh();
      };
      editor.scene.onUpdate?.(() => {
        previewReady();
        const next = editor.scene.getNonDeletedElements();
        if (next === elements) {
          if (settling || !target || issued?.revision === revisionOf(readScene?.())) return;
          settling = true;
          window.setTimeout(settle, 100);
          return;
        }
        elements = next;
        if (target) refresh();
      });
    }
    // Native paste centers the entire batch at the cursor. Override only our
    // tagged inserts, after text measurement and before the single history entry.
    const insert = editor.addElementsFromPasteOrLibrary;
    if (typeof insert === "function" && typeof editor.scene?.getNonDeletedElements === "function") {
      // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Marker local to the serialized editor frame.
      const tag = crypto.randomUUID();
      batchTag = tag;
      readScene = () => editor.scene.getNonDeletedElements();
      // The batch lands at scene coordinates, which can be off screen or under the bottom toolbar.
      // Bring it into view at the person's zoom, zooming out only to fit, and back in on a board
      // saved zoomed far out (up to 100%).
      const toolbar = 96;
      const reveal = (known: Set<string>) => {
        const added = editor.scene.getNonDeletedElements().filter((e) => !known.has(e.id));
        const { width, height } = editor.state;
        if (!added.length || !width || !height || typeof editor.scrollToContent !== "function")
          return;
        const view = editor.state;
        const box = batchBounds(added);
        const left = -view.scrollX;
        const top = -view.scrollY;
        const room = Math.max(height - toolbar, 1);
        const inside =
          box.left >= left &&
          box.top >= top &&
          box.right <= left + width / view.zoom.value &&
          box.bottom <= top + room / view.zoom.value;
        const tiny = view.zoom.value < 0.5;
        if (inside && !tiny) return;
        editor.scrollToContent(added, {
          fitToViewport:
            tiny ||
            (box.right - box.left) * view.zoom.value > width * 0.9 ||
            (box.bottom - box.top) * view.zoom.value > room * 0.9,
          viewportZoomFactor: 0.85,
          maxZoom: tiny ? 1 : view.zoom.value,
        });
      };
      editor.addElementsFromPasteOrLibrary = (options) => {
        const first = options.elements[0];
        const marker = first?.customData?.drawingBatch;
        if (
          !first ||
          typeof marker !== "string" ||
          (marker !== tag && !marker.startsWith(tag + "/"))
        )
          return insert.call(editor, options);
        const request = marker === tag ? undefined : pending;
        if (marker !== tag && (marker !== request?.tag || request.verify || !available())) return;
        const existing = editor.scene.getNonDeletedElements();
        const elements = fitCardText(
          [{ ...first, customData: undefined }, ...options.elements.slice(1)].map(
            restoreBoundPoints,
          ),
          existing,
        );
        const batch = batchBounds(elements);
        const { left, right, top, bottom } = batch;
        let x = (left + right) / 2;
        let y = (top + bottom) / 2;
        if (request) {
          const { anchor, side } = request.placement;
          const { pinned } = request;
          const current = uniqueAnchors(existing).get(anchor);
          if (!matches(pinned, current)) return;
          ({ x, y } = relativeCenter(batch, pinned, side, existing));
          const ids = new Set(existing.map((e) => e.id));
          // A canceled paste event alone doesn't prove the editor put the
          // objects at the requested position (e.g. with grid snapping).
          request.verify = () => {
            const scene = editor.scene.getNonDeletedElements();
            const added = scene.filter((e) => !ids.has(e.id));
            if (added.length !== elements.length || scene.length !== ids.size + added.length)
              return false;
            const original = scene.filter((e) => ids.has(e.id));
            if (!matches(pinned, uniqueAnchors(original).get(anchor))) return false;
            const actual = batchBounds(added);
            return (
              Math.abs((actual.left + actual.right) / 2 - x) <= 1 &&
              Math.abs((actual.top + actual.bottom) / 2 - y) <= 1 &&
              !original.some((e) => overlaps(bounds(e), actual))
            );
          };
        } else {
          if (!existing.length) {
            const lone = insert.call(editor, { ...options, elements });
            reveal(new Set());
            return lone;
          }
          let ceiling = Infinity;
          let collides = false;
          for (const item of existing) {
            const box = bounds(item);
            ceiling = Math.min(ceiling, box.top);
            if (overlaps(batch, box)) collides = true;
          }
          if (collides) y += ceiling - bottom - 32;
        }
        const { zoom, scrollX, scrollY, offsetLeft, offsetTop } = editor.state;
        const known = new Set(existing.map((e) => e.id));
        const placed = insert.call(editor, {
          ...options,
          elements,
          position: {
            clientX: (x + scrollX) * zoom.value + offsetLeft,
            clientY: (y + scrollY) * zoom.value + offsetTop,
          },
        });
        reveal(known);
        return placed;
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
    const nodes = elements.filter(
      (e) => e.type === "rectangle" || e.type === "ellipse" || e.type === "diamond",
    );
    const filled = elements.filter((e) => e.type === "triangle" || nodes.includes(e));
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

    // Shapes are filled with their own color, so text drawn over one must stay legible against it in both themes.
    const rgb = (hex: string) => {
      const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
      if (!m?.[1]) return;
      const full = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
      return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
    };
    // Dark mode renders the canvas through invert(93%) hue-rotate(180deg), which shifts hues too.
    const inDarkMode = ([r = 0, g = 0, b = 0]: number[]) =>
      [
        [-0.574, 1.43, 0.144],
        [0.426, 0.43, 0.144],
        [0.426, 1.43, -0.856],
      ].map(([x = 0, y = 0, z = 0]) =>
        Math.min(
          1,
          Math.max(0, x * (0.93 - 0.86 * r) + y * (0.93 - 0.86 * g) + z * (0.93 - 0.86 * b)),
        ),
      );
    const luminance = (channels: number[]) => {
      const [r = 0, g = 0, b = 0] = channels.map((v) =>
        v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: number[], b: number[]) => {
      const [x, y] = [luminance(a), luminance(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const worstContrast = (ink: number[], back: number[]) =>
      Math.min(contrast(ink, back), contrast(inDarkMode(ink), inDarkMode(back)));
    const onFill = (text: Item, fill: string | undefined) => {
      const ink = rgb(text.color);
      const back = fill === undefined ? undefined : rgb(fill);
      if (!ink || !back || worstContrast(ink, back) >= 3) return text.color;
      const score = (ink: string) => worstContrast(rgb(ink) ?? [], back);
      const best = score("#ffffff") >= score("#1e1e1e") ? "#ffffff" : "#1e1e1e";
      return score(best) < 3 && score("#000000") > score(best) ? "#000000" : best;
    };
    const shapeBehind = (text: Item) => {
      const cx = text.x + text.width / 2;
      const cy = text.y + text.height / 2;
      return filled.findLast((n) => {
        const dx = Math.abs(cx - n.x - n.width / 2);
        const dy = cy - n.y;
        if (dy < 0 || dy > n.height || dx > n.width / 2) return false;
        if (n.type === "triangle") return dx <= (dy / n.height) * (n.width / 2);
        if (n.type === "diamond")
          return dx / (n.width / 2) + Math.abs(dy - n.height / 2) / (n.height / 2) <= 1;
        return true;
      });
    };
    const textStyle = (item: Item, fill = shapeBehind(item)?.color) => ({
      text: item.text,
      strokeColor: onFill(item, fill),
      fontSize: Math.max(
        8,
        Math.min(256, Math.round(item.height / 1.25 / (item.text?.split("\n").length ?? 1))),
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
          ...(index === 0 && batchTag
            ? { customData: { drawingBatch: pending?.tag ?? batchTag } }
            : {}),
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
        if (type === "triangle") {
          return {
            ...base,
            type: "line",
            polygon: true,
            width,
            height,
            backgroundColor: color,
            fillStyle: "solid",
            points: [
              [width / 2, 0],
              [width, height],
              [0, height],
              [width / 2, 0],
            ],
          };
        }
        const label = labels.get(element);
        return {
          ...base,
          id: ids.get(element),
          width,
          height,
          backgroundColor: color,
          fillStyle: "solid",
          label: label && textStyle(label, color),
        };
      });
  }

  type CodeWindowApi = {
    version: 1;
    create: (input: {
      language: string;
      title?: string;
      code: string;
      x: number;
      y: number;
      width: number;
    }) => Promise<{ id: string; textId: string }>;
  };
  // Only the Code window mod (v10+) can build a native one. Stock Excalidraw has no such API.
  const codeWindowApi = () => {
    const api = (window as unknown as { __agentNativeCodeWindow?: CodeWindowApi })
      .__agentNativeCodeWindow;
    return api?.version === 1 && typeof api.create === "function" ? api : undefined;
  };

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
    syncSelection(true);
    connection.onmessage = ({ data }) => {
      if (port !== connection) return;
      if (
        data?.type === "readElements" ||
        data?.type === "updateElements" ||
        data?.type === "setBackground"
      ) {
        // Existing-element access leaves the one-shot createTarget alone. The host sends the
        // target this frame last announced, so a replaced or hidden board refuses it.
        // A refusal names one bounded category, like createContent's, never content.
        const reply = (ok: boolean, result?: object, reason?: string) =>
          connection.postMessage(
            { type: "editResult", id: data.id, ok, data: result, ...(!ok && reason && { reason }) },
            [],
          );
        if (!sceneApi || !available()) return reply(false, undefined, "guest-unavailable");
        // oxlint-disable-next-line effecttsgo/global-date -- The host and isolated frame compare wall-clock expiry.
        if (!target || data.target !== target || !(Date.now() < data.expires))
          return reply(false, undefined, "guest-stale-target");
        try {
          if (data.type === "readElements") return reply(true, sceneApi.read());
          if (pending || creatingCodeWindow) return reply(false, undefined, "guest-pending");
          // A drag, resize, rotate or new shape is mid-gesture: committing now would write over
          // the live elements and split or corrupt Undo. Nothing is changed. Once the person
          // lets go, the same update applies once.
          if (data.type === "updateElements" && sceneApi.moving())
            return reply(false, undefined, "guest-moving");
          if (
            data.type === "updateElements" &&
            sceneApi.editing(data.elements.map((change: { id: string }) => change.id))
          )
            return reply(false, undefined, "guest-label-editing");
          return reply(
            data.type === "updateElements"
              ? sceneApi.update(data.elements)
              : sceneApi.background(data.color),
          );
        } catch {
          return reply(false);
        }
      }
      if (data?.type !== "createContent") return;
      // A refusal names one bounded category for the host's local trace, never content.
      const result = (ok: boolean, reason?: string) =>
        connection.postMessage(
          { type: "editResult", id: data.id, ok, ...(!ok && reason && { reason }) },
          [],
        );
      // oxlint-disable-next-line effecttsgo/global-date -- The host and isolated frame compare wall-clock expiry.
      if (!target || data.target !== target || !(Date.now() < data.expires))
        return result(false, "guest-stale-target");
      if (!available()) return result(false, "guest-unavailable");
      // An in-place edit since the target was announced.
      if (readScene && issued?.revision !== revisionOf(readScene()))
        return result(false, "guest-stale-target");
      if (pending || creatingCodeWindow) return result(false, "guest-pending");
      const pinned = data.placement && anchors?.get(data.placement.anchor);
      if (data.placement && (!batchTag || !pinned)) return result(false, "guest-no-anchor");
      const request: RelativeInsert | undefined = data.placement
        ? { tag: batchTag + "/" + target, pinned, placement: data.placement }
        : undefined;
      if (data.elements.some((e: { type?: string }) => e.type === "codeWindow")) {
        const api = codeWindowApi();
        if (!api) return result(false, "guest-unavailable");
        const [e] = data.elements;
        if (data.placement || data.elements.length !== 1 || !e.codeWindow)
          return result(false, "input-refused");
        creatingCodeWindow = true;
        target = null;
        issued = undefined;
        const started = board();
        void (async () => {
          let applied = true;
          try {
            await api.create({ ...e.codeWindow, x: e.x, y: e.y, width: e.width });
          } catch {
            applied = false;
          }
          creatingCodeWindow = false;
          // The font load is asynchronous: the board may have changed or hidden meanwhile.
          result(
            applied && available() && board() === started,
            !applied ? "unknown" : !available() ? "guest-unavailable" : "guest-stale-target",
          );
          refresh();
        })();
        return;
      }
      pending = request;
      target = null;
      issued = undefined;
      const paste = create(data.elements);
      const unaimed = paste
        ? undefined
        : document.querySelector(".Modal, .excalidraw-wysiwyg")
          ? "guest-no-aim-modal"
          : "guest-no-aim-not-canvas";
      // Excalidraw prevents the default only after its asynchronous native paste.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const applied =
            paste?.defaultPrevented === true &&
            available() &&
            (!request || request.verify?.() === true);
          pending = undefined;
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
          result(
            applied,
            unaimed ??
              (paste?.defaultPrevented === true && !available()
                ? "guest-unavailable"
                : "guest-paste-unhandled"),
          );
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
  new IntersectionObserver((entries) => {
    // An app revealed as its install ends reports hidden and shown together. The last one holds.
    visible = entries.at(-1)?.isIntersecting === true;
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
