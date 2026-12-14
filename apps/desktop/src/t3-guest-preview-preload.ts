// @effect-diagnostics globalTimers:off -- Sandboxed Electron preview preload runs outside the Effect runtime.
import { contextBridge, ipcRenderer } from "electron";
import { installPageWorld } from "./preview/PageWorld.ts";
import { pickElementAtPoint } from "./preview/PickTarget.ts";
import {
  t3PreviewChildCancelPick,
  t3PreviewChildCancelled,
  t3PreviewChildPicked,
  t3PreviewChildStartPick,
} from "./electron/T3GuestPreviewContract.ts";

// Install read-only React fiber inspection in the page world with NO passkey bridge and NO exposed IPC.
const pageWorld = contextBridge.executeInMainWorld({
  func: installPageWorld,
  args: [{}],
});

const OVERLAY_ATTR = "data-t3-guest-picker-overlay";
const ELEMENT_CONTEXT_TIMEOUT_MS = 1_500;
const SENSITIVE_ATTR_PATTERN = /(?:pass|secret|token|card|cvv|cc-|ssn|auth|otp|pin)/i;
const FORM_TAGS = new Set(["input", "textarea", "select", "option"]);

function isOverlayElement(element: Element): boolean {
  return element.hasAttribute(OVERLAY_ATTR) || Boolean(element.closest(`[${OVERLAY_ATTR}]`));
}

function isSensitiveElement(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (FORM_TAGS.has(tag)) return true;
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  const type = element.getAttribute("type") ?? "";
  if (type.toLowerCase() === "password") return true;
  const autocomplete = element.getAttribute("autocomplete") ?? "";
  const name = element.getAttribute("name") ?? "";
  if (SENSITIVE_ATTR_PATTERN.test(autocomplete) || SENSITIVE_ATTR_PATTERN.test(name)) return true;
  if (element.hasAttribute("data-secret") || element.hasAttribute("data-sensitive")) return true;
  return Boolean(
    element.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [data-secret], [data-sensitive]',
    ),
  );
}

function isCrossOriginIframe(element: Element): { crossOrigin: boolean; origin: string | null } {
  if (element.tagName.toLowerCase() !== "iframe") return { crossOrigin: false, origin: null };
  const frame = element as HTMLIFrameElement;
  const src = frame.getAttribute("src") ?? frame.src ?? "";
  let frameOrigin: string | null = null;
  try {
    const parsed = new URL(src, window.location.href);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      frameOrigin = parsed.origin;
    }
  } catch {
    frameOrigin = null;
  }
  try {
    const doc = frame.contentDocument;
    if (doc && doc.location && doc.location.origin === window.location.origin) {
      return { crossOrigin: false, origin: frameOrigin };
    }
    return { crossOrigin: true, origin: frameOrigin };
  } catch {
    return { crossOrigin: true, origin: frameOrigin };
  }
}

function implicitRole(element: Element): string | null {
  const explicit = element.getAttribute("role")?.trim();
  if (explicit) return explicit;
  const tag = element.tagName.toLowerCase();
  if (tag === "button") return "button";
  if (tag === "a" && element.hasAttribute("href")) return "link";
  if (/^h[1-6]$/.test(tag)) return "heading";
  if (tag === "nav") return "navigation";
  if (tag === "main") return "main";
  if (tag === "header") return "banner";
  if (tag === "footer") return "contentinfo";
  if (tag === "form") return "form";
  if (tag === "img") return "img";
  if (tag === "textarea") return "textbox";
  if (tag === "select") return "combobox";
  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (type === "submit" || type === "button" || type === "reset") return "button";
    return "textbox";
  }
  return null;
}

function extractSafeVisibleText(element: Element, maxChars: number): string | null {
  if (isSensitiveElement(element)) return null;
  const parts: string[] = [];
  let length = 0;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") {
        return NodeFilter.FILTER_REJECT;
      }
      if (isSensitiveElement(parent)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let current = walker.nextNode();
  let previousParent: Element | null = null;
  while (current && length < maxChars + 32) {
    const raw = current.textContent ?? "";
    if (raw.trim().length > 0) {
      if (parts.length > 0 && current.parentElement !== previousParent) {
        parts.push(" ");
        length += 1;
      }
      parts.push(raw);
      length += raw.length;
      previousParent = current.parentElement;
    }
    current = walker.nextNode();
  }
  const combined = parts.join("").replace(/\s+/g, " ").trim();
  return combined ? combined.slice(0, maxChars) : null;
}

function extractAccessibleName(element: Element): string | null {
  const ariaLabel = element.getAttribute("aria-label")?.trim();
  if (ariaLabel) return ariaLabel.slice(0, 100);
  const labelledBy = element.getAttribute("aria-labelledby")?.trim();
  if (labelledBy) {
    const texts = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => Boolean(node && !isSensitiveElement(node)))
      .map((node) => extractSafeVisibleText(node, 80))
      .filter((text): text is string => Boolean(text));
    if (texts.length > 0) return texts.join(" ").slice(0, 100);
  }
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  ) {
    if (element.id) {
      const associated = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (associated) {
        const labelText = extractSafeVisibleText(associated, 100);
        if (labelText) return labelText;
      }
    }
    const wrapping = element.closest("label");
    if (wrapping) {
      const labelText = extractSafeVisibleText(wrapping, 100);
      if (labelText) return labelText;
    }
    const type = element.getAttribute("type")?.toLowerCase() ?? "";
    if (type !== "password") {
      const placeholder = element.getAttribute("placeholder")?.trim();
      if (placeholder && !SENSITIVE_ATTR_PATTERN.test(placeholder))
        return placeholder.slice(0, 100);
    }
    return null;
  }
  const alt = element.getAttribute("alt")?.trim();
  if (alt) return alt.slice(0, 100);
  const title = element.getAttribute("title")?.trim();
  if (title) return title.slice(0, 100);
  return extractSafeVisibleText(element, 80);
}

function buildStableSelector(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const id = element.getAttribute("id")?.trim();
  if (id && /^[a-zA-Z][\w-]{0,48}$/.test(id) && !/^[a-f0-9-]{16,}$/i.test(id)) {
    return `#${CSS.escape(id)}`;
  }
  const testId = element.getAttribute("data-testid")?.trim();
  if (testId && testId.length <= 64 && !SENSITIVE_ATTR_PATTERN.test(testId)) {
    return `${tag}[data-testid="${testId.replace(/"/g, '\\"')}"]`;
  }
  const segments: string[] = [];
  let current: Element | null = element;
  while (current && segments.length < 4 && current.tagName.toLowerCase() !== "html") {
    const curTag = current.tagName.toLowerCase();
    const curId = current.getAttribute("id")?.trim();
    if (curId && /^[a-zA-Z][\w-]{0,48}$/.test(curId) && !/^[a-f0-9-]{16,}$/i.test(curId)) {
      segments.unshift(`#${CSS.escape(curId)}`);
      break;
    }
    const curTestId = current.getAttribute("data-testid")?.trim();
    if (curTestId && curTestId.length <= 48 && !SENSITIVE_ATTR_PATTERN.test(curTestId)) {
      segments.unshift(`${curTag}[data-testid="${curTestId.replace(/"/g, '\\"')}"]`);
      break;
    }
    let seg = curTag;
    const parent: Element | null = current.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter(
        (child) => child.tagName === current!.tagName,
      );
      if (sameTag.length > 1) {
        seg += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
      }
    }
    segments.unshift(seg);
    if (curTag === "body") break;
    current = parent;
  }
  return segments.join(" > ");
}

async function resolvePageWorldContext(element: Element) {
  try {
    return await Promise.race([
      pageWorld.elementContext(element),
      new Promise<null>((resolve) =>
        window.setTimeout(() => resolve(null), ELEMENT_CONTEXT_TIMEOUT_MS),
      ),
    ]);
  } catch {
    return null;
  }
}

let activeCleanup: (() => void) | null = null;
let activeRequestId: string | null = null;

function stopPicker() {
  activeCleanup?.();
  activeCleanup = null;
  activeRequestId = null;
}

function startPicker(requestId: string) {
  stopPicker();
  activeRequestId = requestId;

  const host = document.createElement("div");
  host.setAttribute(OVERLAY_ATTR, "1");
  host.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483647;margin:0;padding:0;";
  const shadow = host.attachShadow({ mode: "closed" });

  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;display:none;box-sizing:border-box;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;pointer-events:none;";

  const badge = document.createElement("div");
  badge.style.cssText =
    "position:fixed;display:none;max-width:320px;padding:3px 7px;border-radius:5px;background:#111827;color:#f9fafb;font:500 11px/1.3 -apple-system,BlinkMacSystemFont,ui-sans-serif,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 12px rgba(0,0,0,0.28);pointer-events:none;";

  const shields = document.createElement("div");
  shields.style.cssText = "position:fixed;inset:0;pointer-events:none;";

  function syncIframeShields() {
    shields.replaceChildren();
    for (const frame of document.querySelectorAll("iframe")) {
      const fr = frame.getBoundingClientRect();
      if (fr.width <= 0 || fr.height <= 0) continue;
      const shield = document.createElement("div");
      shield.style.cssText = `position:fixed;left:${Math.round(fr.left)}px;top:${Math.round(fr.top)}px;width:${Math.round(fr.width)}px;height:${Math.round(fr.height)}px;pointer-events:auto;cursor:crosshair;background:transparent;`;
      shields.append(shield);
    }
  }

  shadow.append(shields, box, badge);
  (document.documentElement ?? document.body).append(host);
  syncIframeShields();

  const prevCursor = document.documentElement?.style.cursor ?? "";
  if (document.documentElement) document.documentElement.style.cursor = "crosshair";

  let hovered: Element | null = null;
  let picking = false;

  function renderHighlight(target: Element | null) {
    if (!target || !target.isConnected || isOverlayElement(target)) {
      box.style.display = "none";
      badge.style.display = "none";
      return;
    }
    const r = target.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) {
      box.style.display = "none";
      badge.style.display = "none";
      return;
    }
    box.style.display = "block";
    box.style.left = `${Math.round(r.left)}px`;
    box.style.top = `${Math.round(r.top)}px`;
    box.style.width = `${Math.round(r.width)}px`;
    box.style.height = `${Math.round(r.height)}px`;

    const tag = target.tagName.toLowerCase();
    const role = implicitRole(target);
    const label = role && role !== tag ? `<${tag}> (${role})` : `<${tag}>`;
    badge.textContent = `${label}  ${Math.round(r.width)}×${Math.round(r.height)}`;
    badge.style.display = "block";
    const badgeTop = r.top >= 28 ? r.top - 26 : Math.min(window.innerHeight - 28, r.bottom + 6);
    const badgeLeft = Math.max(6, Math.min(window.innerWidth - 200, r.left));
    badge.style.left = `${Math.round(badgeLeft)}px`;
    badge.style.top = `${Math.round(Math.max(6, badgeTop))}px`;
  }

  function updateAtPoint(clientX: number, clientY: number) {
    hovered = pickElementAtPoint(document, clientX, clientY, isOverlayElement);
    renderHighlight(hovered);
  }

  function onPointerMove(event: PointerEvent | MouseEvent) {
    if (picking) return;
    updateAtPoint(event.clientX, event.clientY);
  }

  function onViewportChange() {
    if (picking) return;
    syncIframeShields();
    renderHighlight(hovered);
  }

  function swallowEvent(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  async function onPointerDown(event: PointerEvent) {
    swallowEvent(event);
    if (picking) return;
    if (event.button !== 0) return;
    picking = true;
    const target =
      pickElementAtPoint(document, event.clientX, event.clientY, isOverlayElement) ?? hovered;
    if (!target) {
      stopPicker();
      ipcRenderer.send(t3PreviewChildCancelled, { requestId, reason: "empty" });
      return;
    }
    const r = target.getBoundingClientRect();
    const frameCheck = isCrossOriginIframe(target);
    const sensitive = isSensitiveElement(target);
    const fallbackSelector = buildStableSelector(target);
    const accessibleName = frameCheck.crossOrigin ? null : extractAccessibleName(target);
    const textSnippet =
      frameCheck.crossOrigin || sensitive ? null : extractSafeVisibleText(target, 160);

    let componentName: string | null = null;
    let source: {
      componentName: string | null;
      functionName: string | null;
      fileName: string | null;
      lineNumber: number | null;
      columnNumber: number | null;
    } | null = null;
    let selector = fallbackSelector;

    if (!frameCheck.crossOrigin) {
      const worldCtx = await resolvePageWorldContext(target);
      if (worldCtx) {
        if (typeof worldCtx.componentName === "string" && worldCtx.componentName.trim()) {
          componentName = worldCtx.componentName.trim();
        }
        if (
          typeof worldCtx.selector === "string" &&
          worldCtx.selector.trim().length > 0 &&
          worldCtx.selector.trim().length <= 200
        ) {
          selector = worldCtx.selector.trim();
        }
        const frames = Array.isArray(worldCtx.stack) ? worldCtx.stack : [];
        const firstReal = frames.find(
          (
            f:
              | {
                  readonly fileName?: unknown;
                  readonly lineNumber?: unknown;
                  readonly columnNumber?: unknown;
                  readonly functionName?: unknown;
                }
              | null
              | undefined,
          ) =>
            typeof f?.fileName === "string" &&
            f.fileName.trim().length > 0 &&
            typeof f.lineNumber === "number" &&
            f.lineNumber >= 1 &&
            !/node_modules|\.vite\/deps|chunk-/i.test(f.fileName),
        );
        if (firstReal) {
          source = {
            componentName: componentName ?? firstReal.functionName ?? null,
            functionName: firstReal.functionName ?? null,
            fileName: firstReal.fileName ?? null,
            lineNumber: firstReal.lineNumber ?? null,
            columnNumber: firstReal.columnNumber ?? null,
          };
        }
      }
    }

    // Keep swallowing the matching mouseup/click that follows this pointerdown.
    const swallowTail = (tailEvent: Event) => {
      tailEvent.preventDefault();
      tailEvent.stopImmediatePropagation();
    };
    window.addEventListener("mouseup", swallowTail, true);
    window.addEventListener("click", swallowTail, true);
    window.setTimeout(() => {
      window.removeEventListener("mouseup", swallowTail, true);
      window.removeEventListener("click", swallowTail, true);
    }, 300);

    const stillCurrent = activeRequestId === requestId;
    stopPicker();
    if (!stillCurrent) return;

    ipcRenderer.send(t3PreviewChildPicked, {
      requestId,
      element: {
        tagName: target.tagName.toLowerCase(),
        role: implicitRole(target),
        accessibleName,
        textSnippet,
        selector,
        componentName,
        source,
        sensitive,
        crossOriginFrame: frameCheck.crossOrigin,
        frameOrigin: frameCheck.origin,
        rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      },
    });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      swallowEvent(event);
      const stillCurrent = activeRequestId === requestId;
      stopPicker();
      if (stillCurrent) {
        ipcRenderer.send(t3PreviewChildCancelled, { requestId, reason: "escape" });
      }
    }
  }

  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("mousemove", onPointerMove, true);
  window.addEventListener("scroll", onViewportChange, true);
  window.addEventListener("resize", onViewportChange, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("mousedown", swallowEvent, true);
  window.addEventListener("mouseup", swallowEvent, true);
  window.addEventListener("click", swallowEvent, true);
  window.addEventListener("auxclick", swallowEvent, true);
  window.addEventListener("contextmenu", swallowEvent, true);
  window.addEventListener("submit", swallowEvent, true);
  window.addEventListener("keydown", onKeyDown, true);

  activeCleanup = () => {
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("mousemove", onPointerMove, true);
    window.removeEventListener("scroll", onViewportChange, true);
    window.removeEventListener("resize", onViewportChange, true);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("mousedown", swallowEvent, true);
    window.removeEventListener("mouseup", swallowEvent, true);
    window.removeEventListener("click", swallowEvent, true);
    window.removeEventListener("auxclick", swallowEvent, true);
    window.removeEventListener("contextmenu", swallowEvent, true);
    window.removeEventListener("submit", swallowEvent, true);
    window.removeEventListener("keydown", onKeyDown, true);
    if (document.documentElement) document.documentElement.style.cursor = prevCursor;
    host.remove();
  };
}

ipcRenderer.on(t3PreviewChildStartPick, (_event, payload: unknown) => {
  if (!payload || typeof payload !== "object") return;
  const requestId = (payload as { requestId?: unknown }).requestId;
  if (typeof requestId === "string" && requestId.length > 0) {
    startPicker(requestId);
  }
});

ipcRenderer.on(t3PreviewChildCancelPick, () => {
  stopPicker();
});
