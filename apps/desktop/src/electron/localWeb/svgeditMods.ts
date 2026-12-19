import type { LocalWebMod } from "../LocalWebManifest.ts";

export interface SolidRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly hex: string;
}

export interface ShadeCluster {
  readonly targetHex: string;
  readonly shades: readonly { readonly hex: string; readonly count: number }[];
  readonly totalShapes: number;
}

const NAMED_COLORS: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  orange: "#ffa500",
  purple: "#800080",
  navy: "#000080",
  teal: "#008080",
  silver: "#c0c0c0",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00ff00",
  aqua: "#00ffff",
  fuchsia: "#ff00ff",
};

function clampByte(n: number) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number) {
  return (
    "#" +
    [clampByte(r), clampByte(g), clampByte(b)].map((v) => v.toString(16).padStart(2, "0")).join("")
  );
}

// Parses only explicit opaque solid colors; excludes gradients (url(...)), none, transparent, and inherit.
export function parseSolidColor(raw: string | null | undefined): SolidRgb | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (
    !trimmed ||
    trimmed === "none" ||
    trimmed === "transparent" ||
    trimmed === "inherit" ||
    trimmed === "currentcolor" ||
    trimmed.startsWith("url(")
  ) {
    return null;
  }
  const named = NAMED_COLORS[trimmed];
  const value = named ?? trimmed;
  const hex3 = /^#([0-9a-f]{3})$/.exec(value);
  if (hex3) {
    const [a, b, c] = hex3[1]!;
    const r = Number.parseInt(a! + a!, 16);
    const g = Number.parseInt(b! + b!, 16);
    const bl = Number.parseInt(c! + c!, 16);
    return { r, g, b: bl, hex: rgbToHex(r, g, bl) };
  }
  const hex6 = /^#([0-9a-f]{6})$/.exec(value);
  if (hex6) {
    const h = hex6[1]!;
    const r = Number.parseInt(h.slice(0, 2), 16);
    const g = Number.parseInt(h.slice(2, 4), 16);
    const b = Number.parseInt(h.slice(4, 6), 16);
    return { r, g, b, hex: "#" + h };
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(
    value,
  );
  if (rgb) {
    if (rgb[4] !== undefined && Number(rgb[4]) < 0.99) return null;
    const r = clampByte(Number(rgb[1]));
    const g = clampByte(Number(rgb[2]));
    const b = clampByte(Number(rgb[3]));
    return { r, g, b, hex: rgbToHex(r, g, b) };
  }
  return null;
}

function rgbToLab(rgb: SolidRgb): readonly [number, number, number] {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = lin(rgb.r);
  const g = lin(rgb.g);
  const b = lin(rgb.b);
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = (r * 0.2126729 + g * 0.7151522 + b * 0.072175) / 1.0;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function shadeDeltaE(a: SolidRgb, b: SolidRgb): number {
  const [l1, a1, b1] = rgbToLab(a);
  const [l2, a2, b2] = rgbToLab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

// Groups near-identical solid fills within `maxDeltaE`, picking the most frequent shade as target.
export function clusterNearShades(
  hexCounts: ReadonlyMap<string, number>,
  maxDeltaE = 14,
): ShadeCluster[] {
  const entries = [...hexCounts.entries()]
    .map(([hex, count]) => ({ rgb: parseSolidColor(hex), count }))
    .filter((entry): entry is { rgb: SolidRgb; count: number } => entry.rgb !== null)
    .toSorted((a, b) => b.count - a.count || a.rgb.hex.localeCompare(b.rgb.hex));

  const used = new Set<string>();
  const clusters: ShadeCluster[] = [];
  for (const seed of entries) {
    if (used.has(seed.rgb.hex)) continue;
    const members = [seed];
    used.add(seed.rgb.hex);
    for (const candidate of entries) {
      if (used.has(candidate.rgb.hex)) continue;
      if (shadeDeltaE(seed.rgb, candidate.rgb) <= maxDeltaE) {
        members.push(candidate);
        used.add(candidate.rgb.hex);
      }
    }
    if (members.length >= 2) {
      clusters.push({
        targetHex: seed.rgb.hex,
        shades: members.map((m) => ({ hex: m.rgb.hex, count: m.count })),
        totalShapes: members.reduce((sum, m) => sum + m.count, 0),
      });
    }
  }
  return clusters;
}

const SHARED_RUNTIME = String.raw`
  const NAMED = ${JSON.stringify(NAMED_COLORS)};
  const SHAPES = new Set(["rect","circle","ellipse","line","polygon","polyline","path","text"]);
  const SKIP_ANCESTORS = new Set(["defs","clippath","mask","pattern","lineargradient","radialgradient","marker","symbol"]);

  function clampByte(n) { return Math.max(0, Math.min(255, Math.round(n))); }
  function rgbToHex(r, g, b) {
    return "#" + [clampByte(r), clampByte(g), clampByte(b)].map((v) => v.toString(16).padStart(2, "0")).join("");
  }
  function parseSolid(raw) {
    if (!raw) return null;
    const t = String(raw).trim().toLowerCase();
    if (!t || t === "none" || t === "transparent" || t === "inherit" || t === "currentcolor" || t.startsWith("url(")) return null;
    const v = NAMED[t] || t;
    const h3 = /^#([0-9a-f]{3})$/.exec(v);
    if (h3) {
      const s = h3[1];
      const r = parseInt(s[0] + s[0], 16), g = parseInt(s[1] + s[1], 16), b = parseInt(s[2] + s[2], 16);
      return { r, g, b, hex: rgbToHex(r, g, b) };
    }
    const h6 = /^#([0-9a-f]{6})$/.exec(v);
    if (h6) {
      const s = h6[1];
      return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16), hex: "#" + s };
    }
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(v);
    if (m) {
      if (m[4] !== undefined && Number(m[4]) < 0.99) return null;
      const r = clampByte(Number(m[1])), g = clampByte(Number(m[2])), b = clampByte(Number(m[3]));
      return { r, g, b, hex: rgbToHex(r, g, b) };
    }
    return null;
  }
  function explicitPaint(el, prop) {
    if (!el || el.nodeType !== 1) return null;
    const inline = el.style && el.style.getPropertyValue ? el.style.getPropertyValue(prop) : "";
    const attr = el.getAttribute(prop);
    const raw = inline && inline.trim() ? inline : attr;
    return parseSolid(raw);
  }
  function isEditableShape(el, root) {
    if (!el || el.nodeType !== 1) return false;
    if (!SHAPES.has(el.localName ? el.localName.toLowerCase() : el.tagName.toLowerCase())) return false;
    for (let cur = el; cur && cur !== root; cur = cur.parentElement) {
      const tag = (cur.localName || cur.tagName || "").toLowerCase();
      if (SKIP_ANCESTORS.has(tag)) return false;
      if (cur.getAttribute("display") === "none" || cur.getAttribute("visibility") === "hidden") return false;
      if (cur.getAttribute("data-locked") === "true" || cur.getAttribute("pointer-events") === "none") return false;
      if (cur.style && (cur.style.display === "none" || cur.style.visibility === "hidden" || cur.style.pointerEvents === "none")) return false;
      const op = cur.getAttribute("opacity");
      if (op !== null && op !== "" && Number(op) === 0) return false;
    }
    return true;
  }
  function editableShapes(canvas) {
    const content = canvas.getSvgContent ? canvas.getSvgContent() : document.getElementById("svgcontent");
    if (!content) return [];
    const out = [];
    for (const el of content.querySelectorAll("*")) {
      if (isEditableShape(el, content)) out.push(el);
    }
    return out;
  }
  function showToast(text) {
    let el = document.getElementById("an-svgedit-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "an-svgedit-toast";
      el.setAttribute("role", "status");
      el.style.cssText = "position:fixed;bottom:48px;left:50%;transform:translateX(-50%);z-index:100000;background:#1f2937;color:#f9fafb;padding:7px 14px;border-radius:8px;font:500 12px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.12);pointer-events:none;";
      document.body.append(el);
    }
    el.textContent = text;
    el.style.display = "block";
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = "none"; }, 3200);
  }
`;

const SELECT_MATCHING_PAINT_SCRIPT = String.raw`(() => {
  if (window.__anSvgeditSelectMatchingPaint) return;
  window.__anSvgeditSelectMatchingPaint = true;
  ${SHARED_RUNTIME}

  function runSelect(prop, hex) {
    const ed = window.svgEditor;
    const canvas = ed && ed.svgCanvas;
    if (!canvas) return;
    const matches = editableShapes(canvas).filter((el) => {
      const p = explicitPaint(el, prop);
      return p && p.hex === hex;
    });
    if (!matches.length) {
      showToast("No unlocked visible shapes match " + prop + " " + hex + ".");
      return;
    }
    canvas.selectOnly(matches, true);
    showToast("Selected " + matches.length + " " + (matches.length === 1 ? "shape" : "shapes") + " with " + prop + " " + hex);
  }

  function openPaintChooser(fill, stroke) {
    const existing = document.getElementById("an-svgedit-paint-dialog");
    if (existing) existing.remove();
    const dialog = document.createElement("dialog");
    dialog.id = "an-svgedit-paint-dialog";
    dialog.setAttribute("aria-label", "Select matching paint");
    dialog.style.cssText = "padding:16px 18px;border-radius:10px;border:1px solid rgba(0,0,0,.18);background:#1f2329;color:#f3f4f6;font:13px/1.45 system-ui,-apple-system,sans-serif;min-width:280px;box-shadow:0 16px 40px rgba(0,0,0,.4);";
    const title = document.createElement("div");
    title.textContent = "Select matching paint";
    title.style.cssText = "font-weight:600;margin-bottom:10px;font-size:14px;";
    const sub = document.createElement("div");
    sub.textContent = "Choose whether to match explicit solid fill or stroke:";
    sub.style.cssText = "color:#9ca3af;font-size:12px;margin-bottom:12px;";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;flex-direction:column;gap:8px;";
    const makeBtn = (label, prop, color) => {
      const b = document.createElement("button");
      b.type = "button";
      b.style.cssText = "display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:#2b313a;color:#f3f4f6;cursor:pointer;font:inherit;text-align:left;";
      const sw = document.createElement("span");
      sw.style.cssText = "width:16px;height:16px;border-radius:4px;border:1px solid rgba(255,255,255,.25);flex-shrink:0;background:" + color.hex;
      const txt = document.createElement("span");
      txt.textContent = label + " (" + color.hex + ")";
      b.append(sw, txt);
      b.onclick = () => { dialog.close(); runSelect(prop, color.hex); };
      return b;
    };
    row.append(makeBtn("Matching fill", "fill", fill), makeBtn("Matching stroke", "stroke", stroke));
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.style.cssText = "margin-top:12px;padding:6px 12px;border-radius:6px;border:1px solid rgba(255,255,255,.14);background:transparent;color:#d1d5db;cursor:pointer;font:12px system-ui,sans-serif;float:right;";
    cancel.onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    dialog.append(title, sub, row, cancel);
    document.body.append(dialog);
    dialog.showModal();
  }

  function triggerSelectMatchingPaint() {
    const ed = window.svgEditor;
    const canvas = ed && ed.svgCanvas;
    if (!canvas) return;
    const selected = (canvas.getSelectedElements ? canvas.getSelectedElements() : []).filter(Boolean);
    if (!selected.length) {
      showToast("Select a shape with a solid fill or stroke first.");
      return;
    }
    const target = selected[0];
    const fill = explicitPaint(target, "fill");
    const stroke = explicitPaint(target, "stroke");
    if (!fill && !stroke) {
      showToast("Selected shape uses a gradient, inherited style, or no solid paint.");
      return;
    }
    if (fill && stroke) {
      openPaintChooser(fill, stroke);
    } else if (fill) {
      runSelect("fill", fill.hex);
    } else {
      runSelect("stroke", stroke.hex);
    }
  }

  window.__anSelectMatchingPaint = triggerSelectMatchingPaint;

  function mount() {
    const cmenu = document.getElementById("se-cmenu_canvas");
    if (cmenu && cmenu.shadowRoot) {
      const list = cmenu.shadowRoot.getElementById("cmenu_canvas");
      if (list && !list.querySelector("#an-select-matching-paint")) {
        const li = document.createElement("li");
        li.className = "separator";
        const a = document.createElement("a");
        a.href = "#select-matching-paint";
        a.id = "an-select-matching-paint";
        a.textContent = "Select matching paint";
        a.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          list.style.display = "none";
          triggerSelectMatchingPaint();
        });
        li.append(a);
        list.append(li);
      }
    }
    const mainMenu = document.getElementById("main_button");
    if (mainMenu && !document.getElementById("an_tool_select_matching_paint")) {
      const item = document.createElement("se-menu-item");
      item.id = "an_tool_select_matching_paint";
      item.setAttribute("label", "Select matching paint");
      item.addEventListener("click", () => triggerSelectMatchingPaint());
      mainMenu.append(item);
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      const toast = document.getElementById("an-svgedit-toast");
      if (toast) toast.style.display = "none";
    }
  }

  document.addEventListener("keydown", onKeyDown);
  mount();
  const obs = new MutationObserver(mount);
  obs.observe(document.body, { childList: true, subtree: true });
})();`;

const MERGE_SHADES_SCRIPT = String.raw`(() => {
  if (window.__anSvgeditMergeShades) return;
  window.__anSvgeditMergeShades = true;
  ${SHARED_RUNTIME}

  function rgbToLab(rgb) {
    const lin = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    const r = lin(rgb.r), g = lin(rgb.g), b = lin(rgb.b);
    const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
    const y = (r * 0.2126729 + g * 0.7151522 + b * 0.072175);
    const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(x), fy = f(y), fz = f(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }
  function deltaE(a, b) {
    const [l1, a1, b1] = rgbToLab(a), [l2, a2, b2] = rgbToLab(b);
    return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
  }
  function findClusters(canvas, maxDeltaE = 14) {
    const shapes = editableShapes(canvas);
    const byHex = new Map();
    for (const el of shapes) {
      const fill = explicitPaint(el, "fill");
      if (!fill) continue;
      let list = byHex.get(fill.hex);
      if (!list) { list = { rgb: fill, elements: [] }; byHex.set(fill.hex, list); }
      list.elements.push(el);
    }
    const entries = [...byHex.values()].sort((a, b) => b.elements.length - a.elements.length || a.rgb.hex.localeCompare(b.rgb.hex));
    const used = new Set();
    const clusters = [];
    for (const seed of entries) {
      if (used.has(seed.rgb.hex)) continue;
      const members = [seed];
      used.add(seed.rgb.hex);
      for (const cand of entries) {
        if (used.has(cand.rgb.hex)) continue;
        if (deltaE(seed.rgb, cand.rgb) <= maxDeltaE) {
          members.push(cand);
          used.add(cand.rgb.hex);
        }
      }
      if (members.length >= 2) {
        clusters.push({
          targetHex: seed.rgb.hex,
          shades: members.map((m) => ({ hex: m.rgb.hex, count: m.elements.length, elements: m.elements })),
          totalShapes: members.reduce((s, m) => s + m.elements.length, 0),
        });
      }
    }
    return clusters;
  }

  function applyClusters(canvas, selectedClusters) {
    const history = canvas.history || {};
    const BatchCommand = history.BatchCommand;
    const ChangeElementCommand = history.ChangeElementCommand;
    const batch = BatchCommand ? new BatchCommand("Merge shades") : null;
    const changed = [];
    for (const cluster of selectedClusters) {
      for (const shade of cluster.shades) {
        if (shade.hex === cluster.targetHex) continue;
        for (const el of shade.elements) {
          const hadInline = !!(el.style && el.style.getPropertyValue("fill"));
          const oldFill = el.getAttribute("fill");
          const oldStyle = el.getAttribute("style");
          if (hadInline) {
            el.style.setProperty("fill", cluster.targetHex);
            if (batch && ChangeElementCommand) {
              batch.addSubCommand(new ChangeElementCommand(el, { style: oldStyle }, "Merge shades"));
            }
          } else {
            el.setAttribute("fill", cluster.targetHex);
            if (batch && ChangeElementCommand) {
              batch.addSubCommand(new ChangeElementCommand(el, { fill: oldFill }, "Merge shades"));
            }
          }
          changed.push(el);
        }
      }
    }
    if (changed.length && batch && canvas.undoMgr) {
      canvas.undoMgr.addCommandToHistory(batch);
    }
    if (changed.length && canvas.call) {
      canvas.call("changed", changed);
    }
    showToast("Merged " + changed.length + " " + (changed.length === 1 ? "shape" : "shapes") + " in 1 undo step.");
  }

  function openMergeShadesDialog() {
    const ed = window.svgEditor;
    const canvas = ed && ed.svgCanvas;
    if (!canvas) return;
    const existing = document.getElementById("an-svgedit-merge-dialog");
    if (existing) existing.remove();
    const clusters = findClusters(canvas);
    const dialog = document.createElement("dialog");
    dialog.id = "an-svgedit-merge-dialog";
    dialog.setAttribute("aria-label", "Merge shades");
    dialog.style.cssText = "padding:18px 20px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:#1f2329;color:#f3f4f6;font:13px/1.45 system-ui,-apple-system,sans-serif;width:min(440px,92vw);box-shadow:0 18px 48px rgba(0,0,0,.45);";
    const hdr = document.createElement("div");
    hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;";
    const h = document.createElement("strong");
    h.textContent = "Merge shades";
    h.style.fontSize = "14px";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.style.cssText = "background:none;border:none;color:#9ca3af;font-size:18px;cursor:pointer;padding:0 4px;";
    closeBtn.onclick = () => dialog.close();
    hdr.append(h, closeBtn);
    dialog.append(hdr);

    if (!clusters.length) {
      const empty = document.createElement("p");
      empty.textContent = "No near-identical solid fills found on unlocked visible shapes.";
      empty.style.cssText = "color:#9ca3af;margin:8px 0 14px;";
      dialog.append(empty);
    } else {
      const desc = document.createElement("p");
      desc.textContent = "Consolidate near-identical solid fills into one swatch in a single undo step. Gradients and inherited styles stay untouched.";
      desc.style.cssText = "color:#9ca3af;font-size:12px;margin:0 0 12px;";
      dialog.append(desc);
      const list = document.createElement("div");
      list.style.cssText = "display:flex;flex-direction:column;gap:8px;max-height:260px;overflow:auto;margin-bottom:14px;";
      const checks = [];
      for (const cluster of clusters) {
        const row = document.createElement("label");
        row.style.cssText = "display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;background:#2b313a;border:1px solid rgba(255,255,255,.1);cursor:pointer;";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = true;
        checks.push({ cb, cluster });
        const swatches = document.createElement("div");
        swatches.style.cssText = "display:flex;align-items:center;gap:4px;";
        for (const s of cluster.shades) {
          const dot = document.createElement("span");
          dot.title = s.hex + " (" + s.count + ")";
          dot.style.cssText = "width:16px;height:16px;border-radius:4px;border:1px solid rgba(255,255,255,.28);background:" + s.hex;
          swatches.append(dot);
        }
        const arrow = document.createElement("span");
        arrow.textContent = "->";
        arrow.style.cssText = "color:#9ca3af;font-size:11px;margin:0 2px;";
        const targetDot = document.createElement("span");
        targetDot.style.cssText = "width:18px;height:18px;border-radius:4px;border:2px solid #f3f4f6;background:" + cluster.targetHex;
        const info = document.createElement("span");
        info.style.cssText = "flex:1;font-size:12px;";
        info.textContent = cluster.shades.length + " shades -> " + cluster.targetHex + " (" + cluster.totalShapes + " shapes)";
        row.append(cb, swatches, arrow, targetDot, info);
        list.append(row);
      }
      dialog.append(list);

      const footer = document.createElement("div");
      footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.textContent = "Cancel";
      cancelBtn.style.cssText = "padding:6px 12px;border-radius:6px;border:1px solid rgba(255,255,255,.16);background:transparent;color:#d1d5db;cursor:pointer;font:12px system-ui,sans-serif;";
      cancelBtn.onclick = () => dialog.close();
      const applyBtn = document.createElement("button");
      applyBtn.type = "button";
      applyBtn.id = "an-svgedit-merge-apply";
      applyBtn.textContent = "Merge selected";
      applyBtn.style.cssText = "padding:6px 14px;border-radius:6px;border:none;background:#2563eb;color:#fff;font:600 12px system-ui,sans-serif;cursor:pointer;";
      applyBtn.onclick = () => {
        const picked = checks.filter((x) => x.cb.checked).map((x) => x.cluster);
        dialog.close();
        if (picked.length) applyClusters(canvas, picked);
      };
      footer.append(cancelBtn, applyBtn);
      dialog.append(footer);
    }

    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }

  window.__anMergeShades = openMergeShadesDialog;

  function mount() {
    const palette = document.querySelector("se-palette");
    if (palette && palette.shadowRoot) {
      const popup = palette.shadowRoot.getElementById("palette_popup");
      if (popup && !popup.querySelector("#an-palette-merge-shades")) {
        const bar = document.createElement("div");
        bar.id = "an-palette-merge-shades";
        bar.style.cssText = "width:100%;margin-top:6px;padding-top:6px;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end;";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = "Merge shades";
        btn.style.cssText = "padding:4px 10px;border-radius:4px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font:500 11px/1.3 system-ui,sans-serif;cursor:pointer;";
        btn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          popup.style.display = "none";
          openMergeShadesDialog();
        };
        bar.append(btn);
        popup.append(bar);
      }
    }
  }

  mount();
  const obs = new MutationObserver(mount);
  obs.observe(document.body, { childList: true, subtree: true });
})();`;

export const svgeditMods: readonly LocalWebMod[] = [
  {
    id: "select-matching-paint",
    name: "Select matching paint",
    description:
      "Select unlocked visible shapes with the same solid fill or stroke without touching gradients or inherited styles.",
    script: SELECT_MATCHING_PAINT_SCRIPT,
  },
  {
    id: "merge-shades",
    name: "Merge shades",
    description:
      "Preview near-identical solid fills from the palette and consolidate them in one undo step.",
    script: MERGE_SHADES_SCRIPT,
  },
];
