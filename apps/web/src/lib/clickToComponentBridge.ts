import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import {
  elementContextToPreviewAnnotation,
  normalizeElementContextSelection,
  type ElementContextSelection,
} from "./elementContext";
import { randomUUID } from "./utils";

export const CLICK_TO_COMPONENT_SOURCE = "click-to-component";

export type ClickToComponentFramework = "react" | "vue" | "svelte" | "astro" | "html";

export interface ClickToComponentStackFrame {
  readonly name?: string;
  readonly file?: string;
}

export interface ClickToComponentPayload {
  readonly framework: ClickToComponentFramework;
  readonly component: string;
  readonly file: string | null;
  readonly line: number | null;
  readonly column: number | null;
  readonly tagName: string;
  readonly selector: string | null;
  readonly pageUrl: string | null;
  readonly pageTitle: string | null;
  readonly htmlPreview: string;
  readonly stack: ReadonlyArray<ClickToComponentStackFrame>;
}

const VALID_FRAMEWORKS = new Set<ClickToComponentFramework>([
  "react",
  "vue",
  "svelte",
  "astro",
  "html",
]);

function readTrimmedString(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
}

function readOptionalInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function parseFileLocation(rawFile: string): {
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
} {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(rawFile);
  if (!match) {
    return { file: rawFile, line: null, column: null };
  }
  const file = match[1]!.trim();
  const line = Number.parseInt(match[2]!, 10);
  const column = match[3] !== undefined ? Number.parseInt(match[3], 10) : null;
  return {
    file: file.length > 0 ? file : rawFile,
    line: Number.isFinite(line) ? line : null,
    column: column !== null && Number.isFinite(column) ? column : null,
  };
}

function parseStack(raw: unknown): Array<ClickToComponentStackFrame> {
  if (!Array.isArray(raw)) return [];
  const frames: Array<ClickToComponentStackFrame> = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const name = readTrimmedString(record.name, 256) ?? undefined;
    const file = readTrimmedString(record.file, 1_024) ?? undefined;
    if (name === undefined && file === undefined) continue;
    frames.push({
      ...(name !== undefined ? { name } : {}),
      ...(file !== undefined ? { file } : {}),
    });
    if (frames.length >= 10) break;
  }
  return frames;
}

/**
 * Parses an incoming `click-to-component` `postMessage` payload (v2 structured object
 * or v1 markdown string) emitted by a preview iframe/webview inspector.
 */
export function parseClickToComponentMessage(data: unknown): ClickToComponentPayload | null {
  if (typeof data !== "object" || data === null) return null;
  const envelope = data as Record<string, unknown>;
  if (envelope.source !== CLICK_TO_COMPONENT_SOURCE || envelope.type !== "component-detected") {
    return null;
  }

  const rawPayload = envelope.payload;
  if (typeof rawPayload === "string") {
    const htmlPreview = readTrimmedString(rawPayload, 4_000);
    if (!htmlPreview) return null;
    const tagMatch = /^<([a-zA-Z0-9-]+)/.exec(htmlPreview);
    const tagName = tagMatch ? tagMatch[1]!.toLowerCase() : "element";
    return {
      framework: "html",
      component: tagName,
      file: null,
      line: null,
      column: null,
      tagName,
      selector: null,
      pageUrl: null,
      pageTitle: null,
      htmlPreview,
      stack: [],
    };
  }

  if (typeof rawPayload !== "object" || rawPayload === null) return null;
  const record = rawPayload as Record<string, unknown>;
  const htmlPreview = readTrimmedString(record.htmlPreview, 4_000);
  const rawComponent = readTrimmedString(record.component, 256);
  const rawTagName = readTrimmedString(record.tagName, 128)?.toLowerCase() ?? null;
  if (!htmlPreview || (!rawComponent && !rawTagName)) return null;

  const rawFramework = readTrimmedString(record.framework, 32)?.toLowerCase();
  const framework: ClickToComponentFramework =
    rawFramework !== undefined && VALID_FRAMEWORKS.has(rawFramework as ClickToComponentFramework)
      ? (rawFramework as ClickToComponentFramework)
      : "html";

  const stack = parseStack(record.stack);
  const rawFile = readTrimmedString(record.file, 1_024);
  const parsedPrimaryFile = rawFile
    ? parseFileLocation(rawFile)
    : stack[0]?.file
      ? parseFileLocation(stack[0].file)
      : null;

  const line = readOptionalInt(record.line) ?? parsedPrimaryFile?.line ?? null;
  const column = readOptionalInt(record.column) ?? parsedPrimaryFile?.column ?? null;
  const tagName = rawTagName ?? rawComponent!.toLowerCase();

  return {
    framework,
    component: rawComponent ?? tagName,
    file: parsedPrimaryFile?.file ?? null,
    line,
    column,
    tagName,
    selector: readTrimmedString(record.selector, 512),
    pageUrl: readTrimmedString(record.pageUrl, 2_048),
    pageTitle: readTrimmedString(record.pageTitle, 512),
    htmlPreview,
    stack,
  };
}

export function clickToComponentToElementSelection(
  payload: ClickToComponentPayload,
  fallbackPageUrl: string,
): ElementContextSelection | null {
  const pageUrl = payload.pageUrl ?? fallbackPageUrl.trim();
  const stack = payload.stack.map((frame) => {
    const loc = frame.file ? parseFileLocation(frame.file) : null;
    return {
      functionName: frame.name ?? null,
      fileName: loc?.file ?? null,
      lineNumber: loc?.line ?? null,
      columnNumber: loc?.column ?? null,
    };
  });

  const source =
    payload.file !== null || payload.line !== null
      ? {
          functionName: payload.component,
          fileName: payload.file,
          lineNumber: payload.line,
          columnNumber: payload.column,
        }
      : (stack[0] ?? null);

  return normalizeElementContextSelection({
    pageUrl,
    pageTitle: payload.pageTitle,
    tagName: payload.tagName,
    selector: payload.selector,
    htmlPreview: payload.htmlPreview,
    componentName: payload.component,
    source,
    stack,
    styles: "",
    pickedAt: "",
  });
}

export function clickToComponentToPreviewAnnotation(
  payload: ClickToComponentPayload,
  options: {
    readonly id?: string;
    readonly pickedAt?: string;
    readonly fallbackPageUrl: string;
  },
): PreviewAnnotationPayload | null {
  const selection = clickToComponentToElementSelection(payload, options.fallbackPageUrl);
  if (!selection) return null;
  const id = options.id ?? randomUUID();
  const pickedAt = options.pickedAt ?? new Date().toISOString();
  return elementContextToPreviewAnnotation(selection, id, pickedAt);
}

export interface ClickToComponentMessageValidation {
  readonly expectedSource?: MessageEventSource | null | undefined;
  readonly getExpectedSource?: (() => MessageEventSource | null) | undefined;
  readonly expectedOrigin?: string | null | undefined;
  readonly expectedNonce?: string | null | undefined;
}

export function resolveExpectedPreviewOrigin(pageUrl: string | null | undefined): string | null {
  const trimmed = pageUrl?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * Validates that a `click-to-component` `MessageEvent` came from the expected preview frame
 * (matching `event.source`, `event.origin` when known, and/or per-preview `nonce`). Fails closed
 * if neither an expected source nor a non-empty nonce is configured.
 */
export function isTrustedClickToComponentMessageEvent(
  event: Pick<MessageEvent, "source" | "origin" | "data">,
  validation: ClickToComponentMessageValidation,
): boolean {
  const hasSourceCheck =
    validation.expectedSource !== undefined || validation.getExpectedSource !== undefined;
  const resolvedSource =
    validation.expectedSource !== undefined
      ? validation.expectedSource
      : (validation.getExpectedSource?.() ?? null);
  const expectedNonce = validation.expectedNonce?.trim() || null;

  // Fail closed when no concrete sender binding is active.
  if (resolvedSource === null && expectedNonce === null) {
    return false;
  }

  if (hasSourceCheck) {
    if (resolvedSource === null || event.source === null || event.source !== resolvedSource) {
      return false;
    }
  }

  const expectedOrigin = validation.expectedOrigin?.trim() || null;
  if (expectedOrigin !== null && expectedOrigin !== "null" && event.origin !== expectedOrigin) {
    return false;
  }

  if (expectedNonce !== null) {
    if (typeof event.data !== "object" || event.data === null) {
      return false;
    }
    const envelope = event.data as Record<string, unknown>;
    if (envelope.nonce !== expectedNonce) {
      return false;
    }
  }

  return true;
}

/**
 * Returns a lightweight, self-contained browser script (inspired by vibe-kanban's
 * click-to-component bridge) that inspects React, Vue, Svelte, Astro, or HTML elements
 * and posts `{ component, file, line, htmlPreview }` back to the embedder window.
 */
export function buildClickToComponentInjectorScript(options?: {
  readonly nonce?: string;
  readonly targetOrigin?: string;
}): string {
  const serializedNonce = JSON.stringify(options?.nonce?.trim() || null);
  const serializedTargetOrigin = JSON.stringify(options?.targetOrigin?.trim() || "*");
  return `(function(){'use strict';if(window.__t3ClickToComponentInstalled)return;window.__t3ClickToComponentInstalled=true;var SOURCE='${CLICK_TO_COMPONENT_SOURCE}';var NONCE=${serializedNonce};var TARGET_ORIGIN=${serializedTargetOrigin};var active=false;var overlay=null;var label=null;function trunc(s,n){return s.length>n?s.slice(0,n)+'...':s;}function htmlPreview(el){var tag=(el.tagName||'element').toLowerCase();var attrs='';if(el.attributes){for(var i=0;i<el.attributes.length;i++){var a=el.attributes[i];attrs+=' '+a.name+'="'+trunc(a.value,50)+'"';}}var text=(el.innerText||'').trim();if(text.length>100)text=text.slice(0,100)+'...';return text?'<'+tag+attrs+'>\\n  '+text+'\\n</'+tag+'>':'<'+tag+attrs+' />';}function findReact(el){var keys=Object.keys(el);for(var i=0;i<keys.length;i++){if(keys[i].indexOf('__reactFiber$')===0||keys[i].indexOf('__reactInternalInstance$')===0){var f=el[keys[i]];while(f){if(typeof f.type==='function'||(f.type&&typeof f.type==='object')){var name=f.type.displayName||f.type.name;if(name&&name[0]!=='_'){var src=f._debugSource||(f._debugOwner&&f._debugOwner._debugSource)||null;return{framework:'react',component:name,file:src&&src.fileName?src.fileName:null,line:src&&src.lineNumber!=null?src.lineNumber:null,column:src&&src.columnNumber!=null?src.columnNumber:null};}}f=f.return;}}}return null;}function findVue(el){var cur=el;for(var d=0;cur&&d<30;d++){var inst=(cur.__VUE__&&cur.__VUE__[0])||cur.__vueParentComponent;if(inst&&inst.type){var t=inst.type;return{framework:'vue',component:t.displayName||t.name||t.__name||'VueComponent',file:t.__file||null,line:null,column:null};}cur=cur.parentElement;}return null;}function findSvelte(el){var cur=el;for(var d=0;cur&&d<30;d++){if(cur.__svelte_meta&&cur.__svelte_meta.loc){var loc=cur.__svelte_meta.loc;var base=String(loc.file||'').split('/').pop()||'SvelteComponent';return{framework:'svelte',component:base.replace(/\\.svelte$/,''),file:loc.file||null,line:loc.line!=null?loc.line:null,column:loc.column!=null?loc.column:null};}cur=cur.parentElement;}return null;}function findAstro(el){var island=el.closest&&el.closest('astro-island');if(!island)return null;var file=island.getAttribute('component-url')||null;var base=file?file.split('?')[0].split('/').pop():'AstroIsland';return{framework:'astro',component:(base||'AstroIsland').replace(/\\.[^.]+$/,''),file:file,line:null,column:null};}function detect(el){var tag=(el.tagName||'element').toLowerCase();var info=findAstro(el)||findReact(el)||findVue(el)||findSvelte(el)||{framework:'html',component:tag,file:null,line:null,column:null};return{framework:info.framework,component:info.component,file:info.file,line:info.line,column:info.column,tagName:tag,pageUrl:window.location.href,pageTitle:document.title||null,htmlPreview:htmlPreview(el)};}function ensureOverlay(){if(overlay)return;overlay=document.createElement('div');overlay.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #3b82f6;background:rgba(59,130,246,0.1);display:none;';label=document.createElement('div');label.style.cssText='position:absolute;top:-22px;left:0;background:#3b82f6;color:#fff;font-size:11px;padding:2px 6px;border-radius:3px;font-family:system-ui,sans-serif;white-space:nowrap;';overlay.appendChild(label);document.body.appendChild(overlay);}function onOver(e){if(!active)return;var el=e.target;if(!el||el===overlay||(overlay&&overlay.contains(el)))return;ensureOverlay();var r=el.getBoundingClientRect();overlay.style.display='block';overlay.style.top=r.top+'px';overlay.style.left=r.left+'px';overlay.style.width=r.width+'px';overlay.style.height=r.height+'px';label.textContent=detect(el).component;}function onClick(e){if(!active)return;e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();var el=e.target;setActive(false);if(!el||el===overlay)return;try{var msg={source:SOURCE,type:'component-detected',version:2,payload:detect(el)};if(NONCE)msg.nonce=NONCE;window.parent.postMessage(msg,TARGET_ORIGIN);}catch(_){}}function setActive(next){if(active===next)return;active=!!next;if(active){ensureOverlay();document.body.style.cursor='crosshair';document.addEventListener('mouseover',onOver,true);document.addEventListener('click',onClick,true);}else{document.removeEventListener('mouseover',onOver,true);document.removeEventListener('click',onClick,true);document.body.style.cursor='';if(overlay&&overlay.parentNode)overlay.parentNode.removeChild(overlay);overlay=null;label=null;}}window.addEventListener('message',function(ev){if(!ev.data||ev.data.source!==SOURCE)return;if(NONCE&&ev.data.nonce!==NONCE)return;if(ev.data.type==='toggle-inspect')setActive(ev.data.payload&&ev.data.payload.active);});})();`;
}

/**
 * Subscribes to `click-to-component` postMessage events from a trusted preview iframe/webview
 * and attaches `{ component, file, line, htmlPreview }` straight into the active thread composer.
 */
export function useClickToComponentBridge({
  enabled,
  threadRef,
  fallbackPageUrl,
  expectedSource,
  getExpectedSource,
  expectedOrigin,
  expectedNonce,
  onDetected,
}: {
  readonly enabled: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly fallbackPageUrl: string;
  readonly expectedSource?: MessageEventSource | null;
  readonly getExpectedSource?: () => MessageEventSource | null;
  readonly expectedOrigin?: string | null;
  readonly expectedNonce?: string | null;
  readonly onDetected?: (
    payload: ClickToComponentPayload,
    annotation: PreviewAnnotationPayload,
  ) => void;
}) {
  const addPreviewAnnotation = useComposerDraftStore((store) => store.addPreviewAnnotation);
  // The preview frame's source and origin are the trust boundary; a nonce is enforced only when the caller
  // also injected one into the preview, since a page that never received it could not send it.
  const activeNonce = expectedNonce ?? null;

  const handleMessage = useEffectEvent((event: MessageEvent) => {
    const resolvedOrigin =
      expectedOrigin !== undefined ? expectedOrigin : resolveExpectedPreviewOrigin(fallbackPageUrl);
    if (
      !isTrustedClickToComponentMessageEvent(event, {
        expectedSource,
        getExpectedSource,
        expectedOrigin: resolvedOrigin,
        expectedNonce: activeNonce,
      })
    ) {
      return;
    }
    const payload = parseClickToComponentMessage(event.data);
    if (!payload) return;
    const annotation = clickToComponentToPreviewAnnotation(payload, {
      fallbackPageUrl,
    });
    if (!annotation) return;
    addPreviewAnnotation(threadRef, annotation);
    onDetected?.(payload, annotation);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window postMessage events from preview click-to-component scripts
  useEffect(() => {
    if (!enabled) return;
    const listener = (event: MessageEvent) => handleMessage(event);
    window.addEventListener("message", listener);
    return () => {
      window.removeEventListener("message", listener);
    };
  }, [enabled]);

  return { nonce: activeNonce } as const;
}
