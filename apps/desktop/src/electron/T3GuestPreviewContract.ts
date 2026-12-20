import { T3_GUEST_PREVIEW_CAPABILITY } from "../../../../agent-native/upstream/packages/mods/desktop/previewCapability.ts";
export { T3_GUEST_PREVIEW_CAPABILITY };

export const t3GuestPreviewOpen = "launcher:t3:preview:open";
export const t3GuestPreviewNavigate = "launcher:t3:preview:navigate";
export const t3GuestPreviewBounds = "launcher:t3:preview:bounds";
export const t3GuestPreviewHistory = "launcher:t3:preview:history";
export const t3GuestPreviewReload = "launcher:t3:preview:reload";
export const t3GuestPreviewStop = "launcher:t3:preview:stop";
export const t3GuestPreviewClose = "launcher:t3:preview:close";
export const t3GuestPreviewPickStart = "launcher:t3:preview:pick-start";
export const t3GuestPreviewPickCancel = "launcher:t3:preview:pick-cancel";
export const t3GuestPreviewEventChannel = "launcher:t3:preview:event";

export const t3PreviewChildStartPick = "launcher:t3:preview-child:pick-start";
export const t3PreviewChildCancelPick = "launcher:t3:preview-child:pick-cancel";
export const t3PreviewChildPicked = "launcher:t3:preview-child:picked";
export const t3PreviewChildCancelled = "launcher:t3:preview-child:cancelled";

export interface T3GuestPreviewRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface T3GuestPreviewTabState {
  readonly tabKey: string;
  readonly url: string;
  readonly title: string | null;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error: string | null;
}

export interface T3GuestPickedSource {
  readonly componentName: string | null;
  readonly functionName: string | null;
  readonly fileName: string | null;
  readonly lineNumber: number | null;
  readonly columnNumber: number | null;
}

export interface T3GuestPickedElement {
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly tagName: string;
  readonly role: string | null;
  readonly accessibleName: string | null;
  readonly textSnippet: string | null;
  readonly selector: string | null;
  readonly componentName: string | null;
  readonly source: T3GuestPickedSource | null;
  readonly crossOriginFrame: boolean;
  readonly frameOrigin: string | null;
  readonly rect: T3GuestPreviewRect;
  readonly pickedAt: string;
}

export type T3GuestPreviewEvent =
  | { readonly type: "state"; readonly state: T3GuestPreviewTabState }
  | { readonly type: "closed"; readonly tabKey: string };

export interface T3GuestPreviewBridge {
  readonly version: 1;
  readonly capability: typeof T3_GUEST_PREVIEW_CAPABILITY;
  readonly open: (input: {
    readonly tabKey: string;
    readonly url: string;
  }) => Promise<T3GuestPreviewTabState>;
  readonly navigate: (input: {
    readonly tabKey: string;
    readonly url: string;
  }) => Promise<T3GuestPreviewTabState>;
  readonly bounds: (input: {
    readonly tabKey: string;
    readonly rect: T3GuestPreviewRect | null;
  }) => Promise<void>;
  readonly history: (input: { readonly tabKey: string; readonly delta: -1 | 1 }) => Promise<void>;
  readonly reload: (input: {
    readonly tabKey: string;
    readonly ignoreCache?: boolean;
  }) => Promise<void>;
  readonly stop: (input: { readonly tabKey: string }) => Promise<void>;
  readonly close: (input: { readonly tabKey: string }) => Promise<void>;
  readonly pickStart: (input: {
    readonly tabKey: string;
    readonly threadId: string;
  }) => Promise<T3GuestPickedElement | null>;
  readonly pickCancel: (input: { readonly tabKey: string }) => Promise<void>;
  readonly subscribe: (listener: (event: T3GuestPreviewEvent) => void) => () => void;
}

const MAX_URL_CHARS = 2048;
const MAX_SANITIZED_URL_CHARS = 512;
const MAX_TAB_KEY_CHARS = 160;
const TAB_KEY_PATTERN = /^[a-zA-Z0-9._:@/-]{1,160}$/;
const TAG_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const COMPONENT_NAME_PATTERN = /^[A-Z_$][A-Za-z0-9_$.]{1,79}$/;
const SENSITIVE_QUERY_KEY =
  /(?:token|auth|key|secret|pass|pwd|code|session|sid|sig|signature|jwt|bearer|cookie|cred|oauth|state|nonce|email|phone|ssn|card|cvv|access|refresh|api)/i;
const SECRET_VALUE_PATTERN =
  /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:sk|pk|ghp|gho|ghu|ghs|glpat|xoxb|xoxp|AIza)[_-]?[A-Za-z0-9_-]{12,})/gi;
const FORM_CONTROL_TAGS = new Set(["input", "textarea", "select", "option"]);
const IGNORED_COMPONENTS = new Set([
  "Anonymous",
  "Fragment",
  "StrictMode",
  "Suspense",
  "Profiler",
  "Provider",
  "Consumer",
  "Context",
  "_default",
]);
const UNTRUSTWORTHY_FILE_PATTERN =
  /(?:^<|^eval$|^anonymous$|^(?:data|blob|javascript|about|chrome|devtools|webpack-internal):|\/node_modules\/|\\node_modules\\|\/\.vite\/deps\/|\/chunk-[a-zA-Z0-9_-]+\.js$)/i;

export function isValidTabKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TAB_KEY_CHARS &&
    TAB_KEY_PATTERN.test(value)
  );
}

export function isValidRect(value: unknown): value is T3GuestPreviewRect {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.x === "number" &&
    Number.isFinite(r.x) &&
    typeof r.y === "number" &&
    Number.isFinite(r.y) &&
    typeof r.width === "number" &&
    Number.isFinite(r.width) &&
    r.width >= 0 &&
    typeof r.height === "number" &&
    Number.isFinite(r.height) &&
    r.height >= 0
  );
}

export function validatePreviewUrl(raw: unknown, forbiddenOrigin?: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_CHARS) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (forbiddenOrigin && parsed.origin === forbiddenOrigin) return null;
  return parsed.href;
}

export function sanitizePreviewPageUrl(raw: string): string {
  const parsed = URL.parse(raw.trim());
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return "";
  const clean = new URL(parsed.origin + parsed.pathname);
  for (const [key, value] of parsed.searchParams.entries()) {
    if (SENSITIVE_QUERY_KEY.test(key)) continue;
    if (value.length >= 48 || SECRET_VALUE_PATTERN.test(value)) {
      SECRET_VALUE_PATTERN.lastIndex = 0;
      continue;
    }
    SECRET_VALUE_PATTERN.lastIndex = 0;
    clean.searchParams.append(key, value);
  }
  const href = clean.href;
  return href.length <= MAX_SANITIZED_URL_CHARS
    ? href
    : `${href.slice(0, MAX_SANITIZED_URL_CHARS - 1)}…`;
}

function scrubText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(SECRET_VALUE_PATTERN, "[redacted]").replace(/\s+/g, " ").trim();
  SECRET_VALUE_PATTERN.lastIndex = 0;
  if (!normalized) return null;
  return normalized.length <= maxChars ? normalized : `${normalized.slice(0, maxChars - 1)}…`;
}

function normalizeSourceFileName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  // Strip local dev-server origin and Vite cache-busting query strings into clean workspace-relative paths.
  const asUrl = URL.parse(value);
  if (asUrl && (asUrl.protocol === "http:" || asUrl.protocol === "https:")) {
    if (
      asUrl.hostname === "127.0.0.1" ||
      asUrl.hostname === "localhost" ||
      asUrl.hostname === "[::1]"
    ) {
      value = asUrl.pathname.replace(/^\/+/, "");
      if (value.startsWith("@fs/")) value = `/${value.slice(4)}`;
    } else {
      return null;
    }
  } else {
    value = value.replace(/[?#].*$/, "");
  }
  if (!value || value.length > 260 || UNTRUSTWORTHY_FILE_PATTERN.test(value)) return null;
  return value;
}

function sanitizeComponentName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!COMPONENT_NAME_PATTERN.test(trimmed) || IGNORED_COMPONENTS.has(trimmed)) return null;
  return trimmed;
}

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function sanitizeSource(raw: unknown): T3GuestPickedSource | null {
  if (!raw || typeof raw !== "object") return null;
  const frame = raw as Record<string, unknown>;
  const fileName = normalizeSourceFileName(frame.fileName);
  const lineNumber = positiveIntOrNull(frame.lineNumber);
  if (!fileName || lineNumber === null) return null;
  return {
    componentName: sanitizeComponentName(frame.componentName),
    functionName: scrubText(frame.functionName, 80),
    fileName,
    lineNumber,
    columnNumber: positiveIntOrNull(frame.columnNumber),
  };
}

function sanitizeFrameOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const parsed = URL.parse(raw.trim());
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.origin;
}

export function sanitizePickedElement(
  raw: unknown,
  authoritativePageUrl: string,
  authoritativePageTitle: string | null,
  nowIso: () => string = () => "",
): T3GuestPickedElement | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const pageUrl = sanitizePreviewPageUrl(authoritativePageUrl);
  if (!pageUrl) return null;
  const rawTag = typeof data.tagName === "string" ? data.tagName.trim().toLowerCase() : "";
  if (!TAG_NAME_PATTERN.test(rawTag)) return null;
  const crossOriginFrame = data.crossOriginFrame === true;
  const isSensitiveControl = FORM_CONTROL_TAGS.has(rawTag) || data.sensitive === true;
  const source = crossOriginFrame ? null : sanitizeSource(data.source);
  const componentName = crossOriginFrame
    ? null
    : (sanitizeComponentName(data.componentName) ?? source?.componentName ?? null);
  const rect = isValidRect(data.rect)
    ? {
        x: Math.round(data.rect.x),
        y: Math.round(data.rect.y),
        width: Math.round(data.rect.width),
        height: Math.round(data.rect.height),
      }
    : { x: 0, y: 0, width: 0, height: 0 };

  return {
    pageUrl,
    pageTitle: scrubText(authoritativePageTitle, 120),
    tagName: rawTag,
    role: scrubText(data.role, 48),
    accessibleName: scrubText(data.accessibleName, 100),
    textSnippet: crossOriginFrame || isSensitiveControl ? null : scrubText(data.textSnippet, 160),
    selector: scrubText(data.selector, 200),
    componentName,
    source,
    crossOriginFrame,
    frameOrigin: crossOriginFrame ? sanitizeFrameOrigin(data.frameOrigin) : null,
    rect,
    pickedAt: nowIso(),
  };
}

export function clampChildBounds(
  hostBounds: T3GuestPreviewRect,
  slotRect: T3GuestPreviewRect,
  zoom = 1,
): T3GuestPreviewRect | null {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const x = Math.max(0, Math.round(slotRect.x * scale));
  const y = Math.max(0, Math.round(slotRect.y * scale));
  const maxWidth = Math.max(0, Math.round(hostBounds.width) - x);
  const maxHeight = Math.max(0, Math.round(hostBounds.height) - y);
  const width = Math.max(0, Math.min(Math.round(slotRect.width * scale), maxWidth));
  const height = Math.max(0, Math.min(Math.round(slotRect.height * scale), maxHeight));
  if (width < 1 || height < 1) return null;
  return {
    x: Math.round(hostBounds.x) + x,
    y: Math.round(hostBounds.y) + y,
    width,
    height,
  };
}
