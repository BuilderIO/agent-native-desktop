// This runs in the editor document. Only the embedding launcher supplies preferences.
function runTools(origin: string) {
  const surface = document.querySelector<HTMLElement>("[data-canvas-tools]")!;
  const grid = surface.querySelector<HTMLElement>(".measurement-grid")!;
  const frame = surface.querySelector<HTMLElement>(".device-mask")!;
  const rulers = surface.querySelector<HTMLElement>(".layout-rulers")!;
  type Axis = "x" | "y";
  type Guide = { axis: Axis; at: number };
  let guides: Guide[] = [];
  let channel: MessagePort | undefined;
  let drag:
    | { id: number; index: number; axis: Axis; start: number; handle: HTMLElement }
    | undefined;
  // FigCraft draws its resizable panels in the same WASM canvas as the document.
  if (document.getElementById("figcraft_canvas")) {
    type View = { home: boolean; presenting: boolean; canvas?: { rect: number[] } };
    const editor = window as Window & { figcraft?: { uiInspect(): Promise<View> } };
    let timer: number | undefined;
    function refresh() {
      window.clearTimeout(timer);
      if (surface.hidden || document.hidden) return;
      timer = window.setTimeout(async () => {
        try {
          const view = await editor.figcraft?.uiInspect();
          if (!view) return;
          surface.style.visibility = view.home || view.presenting ? "hidden" : "";
          if (view.canvas?.rect.length !== 4) return;
          const [left, top, right, bottom] = view.canvas.rect;
          surface.style.inset =
            top +
            "px " +
            (innerWidth - right!) +
            "px " +
            Math.max(68, innerHeight - bottom!) +
            "px " +
            left +
            "px";
        } catch {
          // Inspection pauses while WASM is hidden. Keep the last known bounds.
        }
      }, 100);
    }
    for (const event of ["pointerup", "keyup", "resize", "focus", "load", "visibilitychange"])
      window.addEventListener(event, refresh, true);
    new MutationObserver(refresh).observe(surface, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
    new MutationObserver(refresh).observe(document.body, { childList: true });
  }
  const limit = (axis: Axis) =>
    Math.min(16384, (axis === "x" ? surface.clientWidth : surface.clientHeight) - 1);
  function position(el: HTMLElement, axis: Axis, at: number) {
    el.style.setProperty("--at", at + "px");
    el.setAttribute("aria-valuenow", String(at));
    el.dataset.value = at + " px";
    el.dataset.axis = axis;
  }
  function draw() {
    const lines = guides.map(({ axis, at }, index) => {
      const handle = document.createElement("div");
      handle.className = "guide";
      handle.setAttribute("role", "slider");
      handle.setAttribute("aria-orientation", axis === "x" ? "horizontal" : "vertical");
      handle.setAttribute(
        "aria-label",
        axis === "x" ? surface.dataset.vertical! : surface.dataset.horizontal!,
      );
      handle.setAttribute("aria-valuemin", "20");
      handle.setAttribute("aria-valuemax", "16384");
      handle.tabIndex = 0;
      handle.dataset.index = String(index);
      position(handle, axis, at);
      return handle;
    });
    rulers.querySelector(".guide-lines")!.replaceChildren(...lines);
    for (const button of rulers.querySelectorAll("button")) button.disabled = guides.length >= 32;
  }
  function commit(index: number, axis: Axis, at: number) {
    if (index >= 32) return;
    if (at < 20 || at > limit(axis)) guides.splice(index, 1);
    else guides[index] = { axis, at };
    channel?.postMessage(guides, []);
    draw();
  }
  function point(event: PointerEvent, axis: Axis) {
    const rect = surface.getBoundingClientRect();
    return Math.round(axis === "x" ? event.clientX - rect.left : event.clientY - rect.top);
  }
  rulers.onpointerdown = (event) => {
    const el = event.target;
    if (drag || event.button !== 0 || !(el instanceof HTMLElement) || !el.dataset.axis) return;
    const axis = el.dataset.axis as Axis;
    const index = Number(el.dataset.index ?? guides.length);
    if (index >= 32) return;
    const handle = el.dataset.index === undefined ? document.createElement("div") : el;
    if (handle !== el) {
      handle.className = "guide";
      rulers.querySelector(".guide-lines")!.append(handle);
    }
    el.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, axis, index, start: point(event, axis), handle };
  };
  rulers.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    position(drag.handle, drag.axis, point(event, drag.axis));
  };
  rulers.onpointerup = (event) => {
    if (drag?.id !== event.pointerId) return;
    const { axis, index, start, handle } = drag;
    drag = undefined;
    const at = point(event, axis);
    const current = guides[index];
    if (current && Math.abs(at - start) < 3) {
      position(handle, axis, current.at);
      return;
    }
    commit(index, axis, at);
  };
  rulers.onlostpointercapture = () => {
    if (drag) {
      drag = undefined;
      draw();
    }
  };
  rulers.onclick = (event) => {
    const el = event.target;
    if (event.detail === 0 && el instanceof HTMLButtonElement) {
      const axis = el.dataset.axis as Axis;
      commit(guides.length, axis, Math.round(limit(axis) / 2));
    }
  };
  rulers.ondblclick = (event) => {
    const el = event.target;
    if (el instanceof HTMLElement && el.dataset.index)
      commit(Number(el.dataset.index), el.dataset.axis as Axis, 0);
  };
  rulers.onkeydown = (event) => {
    const el = event.target;
    if (event.key === "Escape" && drag) {
      drag = undefined;
      draw();
      return;
    }
    if (!(el instanceof HTMLElement) || !el.dataset.index) return;
    const index = Number(el.dataset.index);
    const guide = guides[index];
    if (!guide) return;
    const { axis, at } = guide;
    const step = event.shiftKey ? 10 : 1;
    const positions: Record<string, number> = {
      Delete: 0,
      Backspace: 0,
      Home: 20,
      End: limit(axis),
      ArrowLeft: Math.max(20, at - step),
      ArrowUp: Math.max(20, at - step),
      ArrowRight: Math.min(limit(axis), at + step),
      ArrowDown: Math.min(limit(axis), at + step),
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    commit(index, axis, positions[event.key]!);
    rulers.querySelector<HTMLElement>('[data-index="' + index + '"]')?.focus();
  };
  window.addEventListener("message", (event) => {
    if (
      parent === window ||
      event.origin !== origin ||
      event.source !== parent ||
      event.data?.channel !== "artcraft:canvas" ||
      !event.ports[0]
    )
      return;
    channel?.close();
    channel = event.ports[0];
    const { spacing, size, lines, labels } = event.data;
    drag = undefined;
    surface.hidden = !spacing && !size && !lines;
    grid.hidden = !spacing;
    grid.style.backgroundSize = spacing + "px " + spacing + "px";
    frame.hidden = !size;
    if (size) {
      frame.style.aspectRatio = size[0] + "/" + size[1];
      frame.style.width = "min(100cqw, " + (100 * size[0]) / size[1] + "cqh, " + size[0] + "px)";
    }
    rulers.hidden = !lines;
    if (lines) {
      surface.dataset.vertical = labels.vertical;
      surface.dataset.horizontal = labels.horizontal;
      rulers.querySelector("[data-axis=x]")!.setAttribute("aria-label", labels.addVertical);
      rulers.querySelector("[data-axis=y]")!.setAttribute("aria-label", labels.addHorizontal);
    }
    if (JSON.stringify(guides) === JSON.stringify(lines ?? [])) return;
    guides = lines ?? [];
    draw();
  });
}

const markup = `<div data-canvas-tools hidden>
  <div class="measurement-grid"></div>
  <div class="device-mask"></div>
  <div class="layout-rulers">
    <button type="button" data-axis="x"></button>
    <button type="button" data-axis="y"></button>
    <div class="guide-lines"></div>
  </div>
</div>
<style>
[data-canvas-tools] {
  position:absolute;inset:0;overflow:hidden;pointer-events:none;container-type:size;
  --ink:#0c8ce9;--line:#00bce5; color-scheme: light dark;
}
#figcraft_canvas ~ [data-canvas-tools] {inset:40px 44px 68px}
@media(min-width:760px){#figcraft_canvas ~ [data-canvas-tools]{left:296px;right:240px}}
#photocraft_canvas ~ [data-canvas-tools] {inset:98px 42px 40px 44px;--ink:#808080;--line:#00d7ff}
@media(min-width:820px){#photocraft_canvas ~ [data-canvas-tools]{right:332px}}
[data-canvas-tools] .measurement-grid {
  position:absolute;inset:0;opacity:.24;
  background-image:linear-gradient(to right,var(--ink) 1px,transparent 1px),linear-gradient(to bottom,var(--ink) 1px,transparent 1px);
}
[data-canvas-tools] .device-mask {
  position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);box-sizing:border-box;
  border:1px solid white;outline:1px solid #0008;box-shadow:0 0 0 100vmax #0003;
}
[data-canvas-tools] .layout-rulers button,[data-canvas-tools] .guide {
  position:absolute;pointer-events:auto;touch-action:none;padding:0;border:0;user-select:none;
}
[data-canvas-tools] .layout-rulers button {
  background-color:Canvas;color:CanvasText;opacity:.9;
  --ticks:currentColor 0 1px,transparent 1px 10px;
}
[data-canvas-tools] button[data-axis=x]{top:18px;left:0;width:18px;bottom:0;cursor:ew-resize;background-image:repeating-linear-gradient(var(--ticks));background-size:6px 100%;background-position:right bottom;background-repeat:no-repeat}
[data-canvas-tools] button[data-axis=y]{left:18px;top:0;height:18px;right:0;cursor:ns-resize;background-image:repeating-linear-gradient(90deg,var(--ticks));background-size:100% 6px;background-position:right bottom;background-repeat:no-repeat}
[data-canvas-tools] .guide{background:var(--line)}
[data-canvas-tools] .guide::before{content:"";position:absolute;pointer-events:none;background:inherit}
[data-canvas-tools] .guide[data-axis=x]{top:0;left:calc(var(--at) - 4px);width:8px;height:18px;cursor:ew-resize}
[data-canvas-tools] .guide[data-axis=y]{left:0;top:calc(var(--at) - 4px);height:8px;width:18px;cursor:ns-resize}
[data-canvas-tools] .guide[data-axis=x]::before{top:0;left:4px;width:1px;height:100cqh}
[data-canvas-tools] .guide[data-axis=y]::before{top:4px;left:0;height:1px;width:100cqw}
[data-canvas-tools] .guide:is(:hover,:focus-visible)::after{content:attr(data-value);position:absolute;left:20px;top:20px;padding:4px;white-space:nowrap;font:11px system-ui;background:Canvas;color:CanvasText}
</style>`;

export function patchCanvasSource(html: string, origin: string) {
  const canvas = /<canvas id="(?:[a-z_]+_canvas|pdfcraft)"[^>]*><\/canvas>/g;
  if (html.split(canvas).length !== 2 || html.includes("data-canvas-tools")) return html;
  const host = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return html.replace(
    canvas,
    (match) => match + markup + `<script>(${runTools.toString()})(${host});</script>`,
  );
}
