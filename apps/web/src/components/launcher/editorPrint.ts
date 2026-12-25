import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { toastManager } from "../ui/toast";

const PRINT_CHANNEL = "artcraft:print";
const PRINT_DONE_CHANNEL = "artcraft:print:done";
const PRINT_GESTURE_CHANNEL = "artcraft:print:gesture";
const PRINT_EDITORS = new Set(["wordcraft", "gridcraft", "pdfcraft"]);
const PDF_PRINT_EDITORS = new Set(["wordcraft", "gridcraft"]);
const EDITOR_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  wordcraft: "WordCraft",
  gridcraft: "GridCraft",
  pdfcraft: "PdfCraft",
};
const MAX_PDF_BYTES = 64 * 1024 * 1024;
const MAX_SHEET_BYTES = 256 * 1024 * 1024;
const MAX_PRINT_PAGES = 1000;
const MAX_SHEET_PT = 14_400;
const MIN_SHEET_PT = 1;
// Stay under pdfDocument.ts's 32 MiB canvasMaxAreaInBytes (8,388,608 RGBA pixels).
const MAX_RENDER_PIXELS = 8_000_000;
// PNG header dimension caps block decompression bombs before images are decoded.
const MAX_PNG_SIDE = 16_384;
const MAX_PNG_SHEET_PIXELS = 25_000_000;
const MAX_JOB_PIXELS = 512_000_000;
const MAX_TITLE_CHARS = 120;

const PDF_OPEN_TIMEOUT_MS = 15_000;
const PDF_PAGE_TIMEOUT_MS = 10_000;
const PRINT_FRAME_TIMEOUT_MS = 15_000;
const PRINT_PAINT_SETTLE_MS = 100;
const PENDING_CONFIRM_TIMEOUT_MS = 60_000;
const CONFIRM_CLICK_GUARD_MS = 500;
const CHROMIUM_ACTIVATION_MS = 5_000;
const GESTURE_WINDOW_MS = 60_000;
const PRINT_BURST_WINDOW_MS = 30_000;
const MAX_PRINTS_PER_WINDOW = 3;
const REFUSAL_TOAST_COOLDOWN_MS = 3_000;
const FAILURE_TOAST_WINDOW_MS = 10_000;
const MAX_FAILURE_TOASTS_PER_WINDOW = 3;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_IHDR_TYPE = [0x49, 0x48, 0x44, 0x52] as const;
const PNG_IHDR_MIN_BYTES = 33;

export interface PrintPaper {
  readonly widthPt: number;
  readonly heightPt: number;
}

export interface PrintableSheet {
  readonly widthPt: number;
  readonly heightPt: number;
  readonly turned: boolean;
  readonly png: Uint8Array<ArrayBuffer>;
}

export type PrintRequest =
  | {
      readonly kind: "pdf";
      readonly title: string;
      readonly bytes: ArrayBuffer;
    }
  | {
      readonly kind: "sheets";
      readonly title: string;
      readonly paper: PrintPaper;
      readonly sheets: readonly PrintableSheet[];
    };

export type PrintFailureReason =
  | "empty"
  | "too-large"
  | "too-many-pages"
  | "image-too-large"
  | "damaged"
  | "read-failed"
  | "busy"
  | "rate-limited"
  | "timeout"
  | "print-not-started"
  | "print-failed"
  | "tab-switched";

export type ParsedPrintMessage =
  | {
      readonly ok: true;
      readonly request: PrintRequest;
      readonly jobId: number | undefined;
    }
  | {
      readonly ok: false;
      readonly reason: PrintFailureReason;
      readonly jobId: number | undefined;
    };

interface PrintJobFailure {
  readonly reason: PrintFailureReason | "cancelled";
  readonly message: string;
}

function makePrintFailure(
  reason: PrintFailureReason | "cancelled",
  message?: string,
): PrintJobFailure {
  return { reason, message: message ?? reason };
}

function isPrintJobFailure(value: unknown): value is PrintJobFailure {
  return (
    typeof value === "object" &&
    value !== null &&
    "reason" in value &&
    typeof (value as { readonly reason?: unknown }).reason === "string" &&
    "message" in value &&
    typeof (value as { readonly message?: unknown }).message === "string"
  );
}

export function isPrintableEditor(editorId: string): boolean {
  return PRINT_EDITORS.has(editorId);
}

function editorDisplayName(editorId: string): string {
  return EDITOR_DISPLAY_NAMES[editorId] ?? editorId;
}

function isValidPt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MIN_SHEET_PT &&
    value <= MAX_SHEET_PT
  );
}

function hasMagic(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.byteLength < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

/** Reads width and height directly from a PNG's IHDR chunk without decoding pixels. */
export function readPngDimensions(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | undefined {
  if (bytes.byteLength < PNG_IHDR_MIN_BYTES || !hasMagic(bytes, PNG_MAGIC)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8, false) !== 13) return undefined;
  for (let i = 0; i < PNG_IHDR_TYPE.length; i++) {
    if (bytes[12 + i] !== PNG_IHDR_TYPE[i]) return undefined;
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width < 1 || height < 1) return undefined;
  return { width, height };
}

function toBytes(value: unknown): Uint8Array<ArrayBuffer> | undefined {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) {
    return new Uint8Array(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
    );
  }
  return undefined;
}

function sanitizeTitle(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  // Strip control chars and Unicode format chars (including bidi overrides / invisible direction marks),
  // while keeping ZWNJ (U+200C) and ZWJ (U+200D) so Persian/Indic words and joined emoji stay intact.
  const cleaned = value
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    let result = "";
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      cleaned,
    )) {
      if (result.length + segment.length > MAX_TITLE_CHARS) break;
      result += segment;
    }
    return result.trim() || fallback;
  }
  return Array.from(cleaned).slice(0, MAX_TITLE_CHARS).join("").trim() || fallback;
}

function parseGuestErrorReason(value: unknown): PrintFailureReason {
  switch (value) {
    case "empty":
    case "too-large":
    case "too-many-pages":
    case "read-failed":
      return value;
    default:
      return "print-failed";
  }
}

export function parsePrintMessage(editorId: string, data: unknown): ParsedPrintMessage | undefined {
  if (!isPrintableEditor(editorId) || !data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  if (record.channel !== PRINT_CHANNEL) return undefined;
  const jobId =
    typeof record.jobId === "number" && Number.isSafeInteger(record.jobId)
      ? record.jobId
      : undefined;

  if (record.kind === "error") {
    return { ok: false, reason: parseGuestErrorReason(record.reason), jobId };
  }

  const title = sanitizeTitle(record.title, editorDisplayName(editorId));

  if (record.kind === "pdf") {
    if (!PDF_PRINT_EDITORS.has(editorId)) return { ok: false, reason: "damaged", jobId };
    const bytes = toBytes(record.bytes);
    if (!bytes || bytes.byteLength === 0) return { ok: false, reason: "empty", jobId };
    if (bytes.byteLength > MAX_PDF_BYTES) return { ok: false, reason: "too-large", jobId };
    if (!hasMagic(bytes, PDF_MAGIC)) return { ok: false, reason: "damaged", jobId };
    return {
      ok: true,
      jobId,
      request: {
        kind: "pdf",
        title,
        bytes: bytes.buffer,
      },
    };
  }

  if (record.kind === "sheets") {
    if (editorId !== "pdfcraft") return { ok: false, reason: "damaged", jobId };
    if (!isValidPt(record.paperWidthPt) || !isValidPt(record.paperHeightPt)) {
      return { ok: false, reason: "damaged", jobId };
    }
    if (!Array.isArray(record.sheets) || record.sheets.length === 0) {
      return { ok: false, reason: "empty", jobId };
    }
    if (record.sheets.length > MAX_PRINT_PAGES) {
      return { ok: false, reason: "too-many-pages", jobId };
    }
    const sheets: PrintableSheet[] = [];
    let totalBytes = 0;
    let totalPixels = 0;
    for (const item of record.sheets) {
      if (!item || typeof item !== "object") return { ok: false, reason: "damaged", jobId };
      const candidate = item as Record<string, unknown>;
      if (
        !isValidPt(candidate.widthPt) ||
        !isValidPt(candidate.heightPt) ||
        typeof candidate.turned !== "boolean"
      ) {
        return { ok: false, reason: "damaged", jobId };
      }
      const png = toBytes(candidate.png);
      if (!png || png.byteLength === 0) return { ok: false, reason: "empty", jobId };
      const dims = readPngDimensions(png);
      if (!dims) return { ok: false, reason: "damaged", jobId };
      const pixels = dims.width * dims.height;
      if (
        dims.width > MAX_PNG_SIDE ||
        dims.height > MAX_PNG_SIDE ||
        pixels > MAX_PNG_SHEET_PIXELS
      ) {
        return { ok: false, reason: "image-too-large", jobId };
      }
      totalPixels += pixels;
      if (totalPixels > MAX_JOB_PIXELS) {
        return { ok: false, reason: "image-too-large", jobId };
      }
      totalBytes += png.byteLength;
      if (totalBytes > MAX_SHEET_BYTES) return { ok: false, reason: "too-large", jobId };
      sheets.push({
        widthPt: candidate.widthPt,
        heightPt: candidate.heightPt,
        turned: candidate.turned,
        png,
      });
    }
    return {
      ok: true,
      jobId,
      request: {
        kind: "sheets",
        title,
        paper: { widthPt: record.paperWidthPt, heightPt: record.paperHeightPt },
        sheets,
      },
    };
  }

  return { ok: false, reason: "damaged", jobId };
}

function pt(value: number): string {
  return `${Math.round(value * 1000) / 1000}pt`;
}

function sameSize(a: PrintPaper, b: PrintPaper): boolean {
  return Math.abs(a.widthPt - b.widthPt) <= 0.5 && Math.abs(a.heightPt - b.heightPt) <= 0.5;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function planPdfPrintDpi(sheets: readonly PrintPaper[]): number[] {
  const count = Math.max(1, sheets.length);
  const base = count <= 100 ? 300 : count <= 300 ? 200 : 150;
  const perPagePixelCap = Math.min(MAX_RENDER_PIXELS, Math.floor(MAX_JOB_PIXELS / count));
  return sheets.map(({ widthPt, heightPt }) => {
    const squareInches = (widthPt / 72) * (heightPt / 72);
    if (!Number.isFinite(squareInches) || squareInches <= 0) return base;
    const cap = Math.sqrt(perPagePixelCap / squareInches);
    return Number.isFinite(cap) && cap > 0 ? Math.min(base, cap) : base;
  });
}

export function buildPrintDocumentHtml(
  title: string,
  paper: PrintPaper,
  sheets: readonly {
    readonly widthPt: number;
    readonly heightPt: number;
    readonly turned: boolean;
    readonly url: string;
  }[],
): string {
  const pw = pt(paper.widthPt);
  const ph = pt(paper.heightPt);
  let css =
    `html,body{margin:0;padding:0;background:#fff}@page{size:${pw} ${ph};margin:0}` +
    `div{position:relative;overflow:hidden;margin:0;padding:0;width:${pw};height:${ph};break-after:page;page-break-after:always}` +
    `div:last-child{break-after:auto;page-break-after:auto}` +
    `img{display:block;position:absolute;left:0;top:0;margin:0;padding:0;border:0}` +
    `.turned img{width:${ph};height:${pw};transform-origin:0 0;transform:translate(0,${ph}) rotate(-90deg)}`;

  const others: PrintPaper[] = [];
  let body = "";
  for (const sheet of sheets) {
    if (!sheet.url.startsWith("blob:")) {
      throw new Error("Print sheet image must be a host-created blob URL.");
    }
    const src = escapeHtml(sheet.url);
    const size = { widthPt: sheet.widthPt, heightPt: sheet.heightPt };
    if (sheet.turned) {
      body += `<div class="turned"><img alt="" src="${src}"></div>`;
    } else if (sameSize(size, paper)) {
      body += `<div><img alt="" style="width:${pw};height:${ph}" src="${src}"></div>`;
    } else {
      let index = others.findIndex((other) => sameSize(other, size));
      if (index === -1) {
        index = others.length;
        others.push(size);
        const w = pt(sheet.widthPt);
        const h = pt(sheet.heightPt);
        css += `@page s${index}{size:${w} ${h};margin:0}div.s${index}{page:s${index};width:${w};height:${h}}`;
      }
      const w = pt(sheet.widthPt);
      const h = pt(sheet.heightPt);
      body += `<div class="s${index}"><img alt="" style="width:${w};height:${h}" src="${src}"></div>`;
    }
  }

  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob:; style-src 'unsafe-inline'">` +
    `<title>${escapeHtml(title)}</title><style>${css}</style></head><body>${body}</body></html>`
  );
}

function raceTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onStop: () => void,
): Promise<T> {
  if (signal?.aborted) {
    onStop();
    return Promise.reject(makePrintFailure("cancelled"));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      onStop();
      settle(() => reject(makePrintFailure("cancelled")));
    };
    const timer = setTimeout(() => {
      onStop();
      settle(() => reject(makePrintFailure("timeout")));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error)),
    );
  });
}

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw makePrintFailure("print-failed", "Failed to encode print page.");
  return new Uint8Array(await blob.arrayBuffer());
}

export interface IsolatedPdfHandle {
  readonly task: {
    readonly promise: Promise<{
      readonly numPages: number;
      getPage: (pageNumber: number) => Promise<{
        getViewport: (params: { readonly scale: number }) => {
          readonly width: number;
          readonly height: number;
        };
        render: (params: {
          readonly canvas: HTMLCanvasElement;
          readonly canvasContext: CanvasRenderingContext2D;
          readonly scale: number;
          readonly background: string;
          readonly intent: string;
        }) => { readonly promise: Promise<void>; cancel: () => void };
        cleanup: () => void;
      }>;
    }>;
  };
  readonly destroy: () => void;
}

async function loadDefaultIsolatedPdf(): Promise<(bytes: ArrayBuffer) => IsolatedPdfHandle> {
  const { openIsolatedPdf } = await import("../files/pdfDocument");
  return (data) => {
    const handle = openIsolatedPdf(data);
    return {
      destroy: handle.destroy,
      task: {
        promise: handle.task.promise.then((pdf) => ({
          numPages: pdf.numPages,
          getPage: async (pageNumber) => {
            const page = await pdf.getPage(pageNumber);
            return {
              getViewport: ({ scale }) => page.getViewport({ scale }),
              render: ({ canvas, canvasContext, scale, background, intent }) => {
                const viewport = page.getViewport({ scale });
                return page.render({ canvas, canvasContext, viewport, background, intent });
              },
              cleanup: () => page.cleanup(),
            };
          },
        })),
      },
    };
  };
}

export interface RenderPdfOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (page: number, totalPages: number) => void;
  readonly openTimeoutMs?: number;
  readonly pageTimeoutMs?: number;
  readonly openIsolatedPdf?: (bytes: ArrayBuffer) => IsolatedPdfHandle;
  readonly createCanvas?: () => HTMLCanvasElement;
  readonly encodeCanvas?: (canvas: HTMLCanvasElement) => Promise<Uint8Array<ArrayBuffer>>;
}

export async function renderPdfToPrintSheets(
  bytes: ArrayBuffer,
  options?: RenderPdfOptions,
): Promise<{ readonly paper: PrintPaper; readonly sheets: readonly PrintableSheet[] }> {
  const signal = options?.signal;
  const openTimeoutMs = options?.openTimeoutMs ?? PDF_OPEN_TIMEOUT_MS;
  const pageTimeoutMs = options?.pageTimeoutMs ?? PDF_PAGE_TIMEOUT_MS;
  const openIsolated = options?.openIsolatedPdf ?? (await loadDefaultIsolatedPdf());
  const createCanvas = options?.createCanvas ?? (() => document.createElement("canvas"));
  const encodeCanvas = options?.encodeCanvas ?? canvasToPng;

  const isolated = openIsolated(bytes);
  try {
    const pdf = await raceTimeoutAndAbort(isolated.task.promise, openTimeoutMs, signal, () =>
      isolated.destroy(),
    );
    if (pdf.numPages < 1) throw makePrintFailure("empty");
    if (pdf.numPages > MAX_PRINT_PAGES) throw makePrintFailure("too-many-pages");

    const rawSizes: PrintPaper[] = [];
    const paperSizes: PrintPaper[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await raceTimeoutAndAbort(pdf.getPage(pageNumber), pageTimeoutMs, signal, () =>
        isolated.destroy(),
      );
      try {
        const natural = page.getViewport({ scale: 1 });
        const rawW = Math.max(MIN_SHEET_PT, Number.isFinite(natural.width) ? natural.width : 612);
        const rawH = Math.max(MIN_SHEET_PT, Number.isFinite(natural.height) ? natural.height : 792);
        rawSizes.push({ widthPt: rawW, heightPt: rawH });
        const fit = Math.min(1, MAX_SHEET_PT / rawW, MAX_SHEET_PT / rawH);
        paperSizes.push({
          widthPt: Math.max(MIN_SHEET_PT, rawW * fit),
          heightPt: Math.max(MIN_SHEET_PT, rawH * fit),
        });
      } finally {
        page.cleanup();
      }
    }

    const dpis = planPdfPrintDpi(rawSizes);
    const perPagePixelCap = Math.min(
      MAX_RENDER_PIXELS,
      Math.floor(MAX_JOB_PIXELS / Math.max(1, rawSizes.length)),
    );
    const sheets: PrintableSheet[] = [];
    let totalBytes = 0;
    const canvas = createCanvas();
    for (let index = 0; index < rawSizes.length; index++) {
      options?.onProgress?.(index + 1, rawSizes.length);
      let renderTask: { readonly promise: Promise<void>; cancel: () => void } | undefined;
      const stopPage = () => {
        try {
          renderTask?.cancel();
        } catch {
          // Ignore cancel errors when worker is being terminated.
        }
        isolated.destroy();
      };
      const page = await raceTimeoutAndAbort(
        pdf.getPage(index + 1),
        pageTimeoutMs,
        signal,
        stopPage,
      );
      try {
        let scale = dpis[index]! / 72;
        let viewport = page.getViewport({ scale });
        const viewportArea = viewport.width * viewport.height;
        if (Number.isFinite(viewportArea) && viewportArea > perPagePixelCap) {
          scale *= Math.sqrt(perPagePixelCap / viewportArea);
          viewport = page.getViewport({ scale });
        }
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw makePrintFailure("print-failed", "Print canvas unavailable.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        renderTask = page.render({
          canvas,
          canvasContext: context,
          scale,
          background: "white",
          intent: "print",
        });
        await raceTimeoutAndAbort(renderTask.promise, pageTimeoutMs, signal, stopPage);
        const png = await raceTimeoutAndAbort(
          encodeCanvas(canvas),
          pageTimeoutMs,
          signal,
          stopPage,
        );
        totalBytes += png.byteLength;
        if (totalBytes > MAX_SHEET_BYTES) throw makePrintFailure("too-large");
        sheets.push({
          widthPt: paperSizes[index]!.widthPt,
          heightPt: paperSizes[index]!.heightPt,
          turned: false,
          png,
        });
      } finally {
        page.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    return { paper: paperSizes[0]!, sheets };
  } catch (error) {
    if (isPrintJobFailure(error)) throw error;
    throw makePrintFailure("damaged", error instanceof Error ? error.message : String(error));
  } finally {
    isolated.destroy();
  }
}

interface ActivePrint {
  readonly cleanup: () => void;
}

interface PrintBurstEntry {
  readonly at: number;
}

interface HostInputTrack {
  count: number;
  now: () => number;
  readonly detach: () => void;
}

interface PendingConfirmSlot {
  readonly editorId: string;
  jobId: number | undefined;
  title: string;
  shownAt: number;
  timer: ReturnType<typeof setTimeout>;
  readonly prompt: PrintConfirmHandle;
  notifyOldDone: () => void;
  onExpire: () => void;
}

interface QueuedConfirmEntry {
  readonly editorId: string;
  readonly jobId: number | undefined;
  readonly title: string;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly show: () => void;
  readonly cancel: () => void;
}

export interface PrintCoordinator {
  activeController: AbortController | undefined;
  activePrint: ActivePrint | undefined;
  lastHostInputAt: number;
  activationConsumedAt: number | undefined;
  pendingConfirm: PendingConfirmSlot | undefined;
  readonly confirmQueue: QueuedConfirmEntry[];
  readonly hostInputTracks: WeakMap<Window, HostInputTrack>;
  readonly recentPrintsByEditor: Map<string, PrintBurstEntry[]>;
  readonly recentFailureToastsByEditor: Map<
    string,
    Array<{ readonly reason: PrintFailureReason; readonly at: number }>
  >;
}

export function createPrintCoordinator(): PrintCoordinator {
  return {
    activeController: undefined,
    activePrint: undefined,
    lastHostInputAt: Number.NEGATIVE_INFINITY,
    activationConsumedAt: undefined,
    pendingConfirm: undefined,
    confirmQueue: [],
    hostInputTracks: new WeakMap(),
    recentPrintsByEditor: new Map(),
    recentFailureToastsByEditor: new Map(),
  };
}

const defaultCoordinator = createPrintCoordinator();

function trackHostInput(
  coordinator: PrintCoordinator,
  host: Window,
  now: () => number,
): () => void {
  const existing = coordinator.hostInputTracks.get(host);
  if (existing) {
    existing.count++;
    existing.now = now;
    return () => {
      existing.count--;
      if (existing.count <= 0) {
        coordinator.hostInputTracks.delete(host);
        existing.detach();
      }
    };
  }
  const onTrustedHostInput = (event: Event) => {
    if (!event.isTrusted) return;
    coordinator.lastHostInputAt = track.now();
  };
  const track: HostInputTrack = {
    count: 1,
    now,
    detach: () => {
      host.removeEventListener("pointerdown", onTrustedHostInput, { capture: true });
      host.removeEventListener("keydown", onTrustedHostInput, { capture: true });
      host.removeEventListener("drop", onTrustedHostInput, { capture: true });
    },
  };
  host.addEventListener("pointerdown", onTrustedHostInput, { capture: true, passive: true });
  host.addEventListener("keydown", onTrustedHostInput, { capture: true, passive: true });
  host.addEventListener("drop", onTrustedHostInput, { capture: true, passive: true });
  coordinator.hostInputTracks.set(host, track);
  return () => {
    track.count--;
    if (track.count <= 0) {
      coordinator.hostInputTracks.delete(host);
      track.detach();
    }
  };
}

/** Installs the Desktop input monitor at app startup so the click that opens an app is recorded. */
export function startDesktopPrintInputMonitor(
  host: Window | undefined = typeof window !== "undefined" ? window : undefined,
  coordinator: PrintCoordinator = defaultCoordinator,
  now: () => number = Date.now,
): () => void {
  if (!host) return () => {};
  return trackHostInput(coordinator, host, now);
}

function drainConfirmQueue(coordinator: PrintCoordinator) {
  while (!coordinator.pendingConfirm && coordinator.confirmQueue.length > 0) {
    const next = coordinator.confirmQueue.shift()!;
    clearTimeout(next.timer);
    next.show();
  }
}

/** Let the host renderer paint toast dismissal before a modal window.print() freezes the main thread. */
function waitForHostPaint(doc: Document, signal?: AbortSignal): Promise<void> {
  const view = doc.defaultView;
  const raf = view?.requestAnimationFrame;
  if (typeof raf !== "function") return Promise.resolve();
  if (signal?.aborted) return Promise.reject(makePrintFailure("cancelled"));
  return new Promise<void>((resolve, reject) => {
    let firstId = 0;
    let secondId = 0;
    let settled = false;
    const cancelRaf = view?.cancelAnimationFrame;
    const cleanupWait = () => {
      clearTimeout(fallbackTimer);
      signal?.removeEventListener("abort", onAbort);
      if (typeof cancelRaf === "function") {
        if (firstId) cancelRaf.call(view, firstId);
        if (secondId) cancelRaf.call(view, secondId);
      }
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanupWait();
      resolve();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupWait();
      reject(makePrintFailure("cancelled"));
    };
    const fallbackTimer = setTimeout(finish, PRINT_PAINT_SETTLE_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    firstId = raf.call(view, () => {
      if (settled) return;
      secondId = raf.call(view, finish);
    });
  });
}

export interface PrintSheetsOptions {
  readonly signal?: AbortSignal;
  readonly frameTimeoutMs?: number;
  readonly coordinator?: PrintCoordinator;
  readonly isVisible?: () => boolean;
  readonly onBeforePrintDialog?: () => void;
  readonly onWaitingForAfterPrint?: () => void;
}

export async function printSheetsInHost(
  doc: Document,
  title: string,
  paper: PrintPaper,
  sheets: readonly PrintableSheet[],
  options?: PrintSheetsOptions,
): Promise<void> {
  const coordinator = options?.coordinator ?? defaultCoordinator;
  if (coordinator.activePrint) throw makePrintFailure("busy");
  const body = doc.body;
  if (!body) throw makePrintFailure("print-failed", "No host document body.");

  const signal = options?.signal;
  const frameTimeoutMs = options?.frameTimeoutMs ?? PRINT_FRAME_TIMEOUT_MS;

  const urls = sheets.map((sheet) =>
    URL.createObjectURL(new Blob([sheet.png], { type: "image/png" })),
  );
  // oxlint-disable-next-line react/iframe-missing-sandbox -- Sandbox is set immediately below (allow-same-origin allow-modals, no scripts).
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute(
    "style",
    "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none",
  );
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    frame.remove();
    for (const url of urls) URL.revokeObjectURL(url);
    if (coordinator.activePrint?.cleanup === cleanup) coordinator.activePrint = undefined;
  };
  coordinator.activePrint = { cleanup };

  try {
    const html = buildPrintDocumentHtml(
      title,
      paper,
      sheets.map((sheet, index) => ({
        widthPt: sheet.widthPt,
        heightPt: sheet.heightPt,
        turned: sheet.turned,
        url: urls[index]!,
      })),
    );
    const loaded = new Promise<void>((resolve, reject) => {
      frame.addEventListener("load", () => resolve(), { once: true });
      frame.addEventListener("error", () => reject(makePrintFailure("print-failed")), {
        once: true,
      });
    });
    frame.srcdoc = html;
    body.appendChild(frame);
    await raceTimeoutAndAbort(loaded, frameTimeoutMs, signal, cleanup);

    const contentWindow = frame.contentWindow;
    const contentDoc = frame.contentDocument;
    if (!contentWindow || !contentDoc) throw makePrintFailure("print-failed");

    for (const img of Array.from(contentDoc.images)) {
      if (typeof img.decode === "function") {
        await raceTimeoutAndAbort(img.decode(), frameTimeoutMs, signal, cleanup);
      }
    }

    if (signal?.aborted) throw makePrintFailure("cancelled");
    if (options?.isVisible && !options.isVisible()) throw makePrintFailure("tab-switched");

    let sawBeforePrint = false;
    let sawAfterPrint = false;
    let notifiedBeforeDialog = false;
    const notifyBeforeDialog = () => {
      if (notifiedBeforeDialog) return;
      notifiedBeforeDialog = true;
      options?.onBeforePrintDialog?.();
    };
    const finished = Promise.withResolvers<void>();
    const onBeforePrint = () => {
      sawBeforePrint = true;
      notifyBeforeDialog();
    };
    const detach = () => {
      contentWindow.removeEventListener("beforeprint", onBeforePrint);
      contentWindow.removeEventListener("afterprint", onAfterPrint);
      signal?.removeEventListener("abort", finishPrint);
    };
    const finishPrint = () => {
      detach();
      cleanup();
      finished.resolve();
    };
    const onAfterPrint = () => {
      sawAfterPrint = true;
      finishPrint();
    };
    contentWindow.addEventListener("beforeprint", onBeforePrint, { once: true });
    contentWindow.addEventListener("afterprint", onAfterPrint, { once: true });
    signal?.addEventListener("abort", finishPrint, { once: true });

    notifyBeforeDialog();
    await waitForHostPaint(doc, signal);
    if (signal?.aborted) {
      detach();
      throw makePrintFailure("cancelled");
    }
    if (options?.isVisible && !options.isVisible()) {
      detach();
      throw makePrintFailure("tab-switched");
    }
    contentWindow.focus();
    contentWindow.print();

    if (sawAfterPrint || cleaned) {
      detach();
      return;
    }

    if (!sawBeforePrint) {
      detach();
      cleanup();
      throw makePrintFailure("print-not-started");
    }

    options?.onWaitingForAfterPrint?.();
    await finished.promise;
  } catch (error) {
    cleanup();
    throw error;
  }
}

function failureNotice(reason: PrintFailureReason): {
  readonly type: "error" | "info";
  readonly title: string;
  readonly description: string;
} {
  switch (reason) {
    case "empty":
      return {
        type: "error",
        title: m(msg("Couldn't print this document")),
        description: m(msg("The document is empty.")),
      };
    case "too-large":
      return {
        type: "error",
        title: m(msg("Couldn't print this document")),
        description: m(msg("The document is too large to print.")),
      };
    case "too-many-pages":
      return {
        type: "error",
        title: m(msg("Couldn't print this document")),
        description: m(msg("The document has too many pages to print.")),
      };
    case "image-too-large":
      return {
        type: "error",
        title: m(msg("Couldn't print this document")),
        description: m(msg("One or more pages are too large to print.")),
      };
    case "damaged":
      return {
        type: "error",
        title: m(msg("Couldn't print this document")),
        description: m(msg("The document could not be read.")),
      };
    case "timeout":
      return {
        type: "error",
        title: m(msg("Printing timed out")),
        description: m(msg("The document took too long to prepare.")),
      };
    case "busy":
      return {
        type: "info",
        title: m(msg("Another document is already printing")),
        description: m(msg("Wait for it to finish, then try again.")),
      };
    case "rate-limited":
      return {
        type: "info",
        title: m(msg("Too many print requests")),
        description: m(msg("Wait a moment, then try printing again.")),
      };
    case "tab-switched":
      return {
        type: "info",
        title: m(msg("Printing stopped")),
        description: m(msg("Switch back to the app and try printing again.")),
      };
    case "print-not-started":
      return {
        type: "error",
        title: m(msg("Printing didn't start")),
        description: m(msg("Try printing again.")),
      };
    case "read-failed":
    case "print-failed":
      return {
        type: "error",
        title: m(msg("Couldn't print this document")),
        description: m(msg("Try printing again.")),
      };
  }
}

export interface PrintConfirmHandle {
  readonly update: (
    title: string,
    description: string,
    onPrint: () => boolean,
    onDismiss: () => void,
  ) => void;
  readonly close: () => void;
}

export interface PrintNotifier {
  readonly showFailure: (
    reason: PrintFailureReason,
    notice: {
      readonly type: "error" | "info";
      readonly title: string;
      readonly description: string;
    },
  ) => void;
  readonly startProgress: (onCancel: () => void) => {
    readonly update: (description: string) => void;
    readonly close: () => void;
  };
  readonly showDialogOpen: (onCancel: () => void) => {
    readonly close: () => void;
  };
  readonly offerPrintConfirm: (
    title: string,
    description: string,
    onPrint: () => boolean,
    onDismiss: () => void,
  ) => PrintConfirmHandle;
}

const defaultNotifier: PrintNotifier = {
  showFailure: (_reason, notice) => {
    toastManager.add({
      type: notice.type,
      title: notice.title,
      description: notice.description,
    });
  },
  startProgress: (onCancel) => {
    const cancelLabel = m(msg({ context: "verb, cancels a print job" })`Cancel`);
    let closed = false;
    const handleClose = () => {
      if (closed) return;
      closed = true;
      onCancel();
    };
    const id = toastManager.add({
      type: "loading",
      title: m(msg("Preparing to print")),
      description: m(msg("Getting your document ready…")),
      timeout: 0,
      onClose: handleClose,
      actionProps: {
        children: cancelLabel,
        onClick: () => {
          if (closed) return;
          toastManager.close(id);
        },
      },
      data: {
        onClose: handleClose,
        instantDismiss: true,
      },
    });
    return {
      update: (description) => {
        if (closed) return;
        toastManager.update(id, { description });
      },
      close: () => {
        if (closed) return;
        closed = true;
        toastManager.close(id);
      },
    };
  },
  showDialogOpen: (onCancel) => {
    const cancelLabel = m(msg({ context: "verb, cancels a print job" })`Cancel`);
    let closed = false;
    const handleClose = () => {
      if (closed) return;
      closed = true;
      onCancel();
    };
    const id = toastManager.add({
      type: "info",
      title: m(msg("Print dialog is open")),
      description: m(msg("Finish printing, or cancel if the dialog already closed.")),
      timeout: 0,
      onClose: handleClose,
      actionProps: {
        children: cancelLabel,
        onClick: () => {
          if (closed) return;
          toastManager.close(id);
        },
      },
      data: {
        onClose: handleClose,
        instantDismiss: true,
      },
    });
    return {
      close: () => {
        if (closed) return;
        closed = true;
        toastManager.close(id);
      },
    };
  },
  offerPrintConfirm: (title, description, onPrint, onDismiss) => {
    const printLabel = m(msg({ context: "verb, opens the print dialog" })`Print`);
    let closed = false;
    let currentOnPrint = onPrint;
    let currentOnDismiss = onDismiss;
    // Base UI calls top-level onClose on swipe, Escape, and X so dismissed notices never leave stale state.
    const handleDismiss = () => {
      if (closed) return;
      closed = true;
      currentOnDismiss();
    };
    const handleActionClick = () => {
      if (closed) return;
      if (!currentOnPrint()) return;
      closed = true;
      toastManager.close(id);
    };
    const id = toastManager.add({
      type: "info",
      title,
      description,
      timeout: 0,
      onClose: handleDismiss,
      actionProps: {
        children: printLabel,
        onClick: handleActionClick,
      },
      data: {
        onClose: handleDismiss,
      },
    });
    return {
      update: (nextTitle, nextDescription, nextOnPrint, nextOnDismiss) => {
        if (closed) return;
        currentOnPrint = nextOnPrint;
        currentOnDismiss = nextOnDismiss;
        toastManager.update(id, {
          title: nextTitle,
          description: nextDescription,
          onClose: handleDismiss,
          actionProps: {
            children: printLabel,
            onClick: handleActionClick,
          },
          data: {
            onClose: handleDismiss,
          },
        });
      },
      close: () => {
        if (closed) return;
        closed = true;
        toastManager.close(id);
      },
    };
  },
};

function defaultHasUserActivation(host: Window): boolean {
  const activation = (
    host.navigator as { readonly userActivation?: { readonly isActive: boolean } } | undefined
  )?.userActivation;
  return activation ? activation.isActive : true;
}

function isConnectedElement(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if ("isConnected" in value) {
    return (value as { readonly isConnected?: unknown }).isConnected !== false;
  }
  return true;
}

function isToastElement(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const closest = (value as { closest?: (selector: string) => Element | null }).closest;
  return typeof closest === "function" && Boolean(closest.call(value, "[data-slot^='toast']"));
}

function isRealFocusTarget(doc: Document | undefined, value: Element | null): value is Element {
  if (!value || value === doc?.body || value === doc?.documentElement) return false;
  if (!isConnectedElement(value) || isToastElement(value)) return false;
  return true;
}

function canRestoreFocus(
  doc: Document | undefined,
  current: Element | null,
  previous: Element | null,
  fromToastCancel = false,
): boolean {
  if (!isRealFocusTarget(doc, previous)) return false;
  if (
    !current ||
    current === doc?.body ||
    current === doc?.documentElement ||
    current === previous ||
    !isConnectedElement(current)
  ) {
    return true;
  }
  if (fromToastCancel && isToastElement(current)) return true;
  return false;
}

export interface ConnectEditorPrintOptions {
  readonly renderPdf?: typeof renderPdfToPrintSheets;
  readonly printSheets?: typeof printSheetsInHost;
  readonly coordinator?: PrintCoordinator;
  readonly notifier?: PrintNotifier;
  readonly now?: () => number;
  readonly hasUserActivation?: () => boolean;
  readonly gestureWindowMs?: number;
  readonly burstWindowMs?: number;
  readonly maxPrintsPerWindow?: number;
  readonly pendingReturnTimeoutMs?: number;
  readonly confirmClickGuardMs?: number;
}

export interface EditorPrintHandle {
  readonly disconnect: () => void;
  readonly onVisible: () => void;
  readonly onHidden: () => void;
}

type PendingHiddenPayload =
  | {
      readonly kind: "prepared";
      readonly jobId: number | undefined;
      readonly title: string;
      readonly paper: PrintPaper;
      readonly sheets: readonly PrintableSheet[];
      readonly burstEntry: PrintBurstEntry | undefined;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: "request";
      readonly jobId: number | undefined;
      readonly request: PrintRequest;
      readonly timer: ReturnType<typeof setTimeout>;
    };

type MissedPrintNote =
  | {
      readonly kind: "expired";
      readonly title: string;
    }
  | {
      readonly kind: "failed";
      readonly title: string;
      readonly reason: PrintFailureReason;
    };

export function connectEditorPrint(
  host: Window,
  frame: HTMLIFrameElement,
  editorId: string,
  origin: string,
  isVisible: () => boolean,
  options?: ConnectEditorPrintOptions,
): EditorPrintHandle {
  if (!isPrintableEditor(editorId)) {
    return {
      disconnect: () => {},
      onVisible: () => {},
      onHidden: () => {},
    };
  }
  const renderPdf = options?.renderPdf ?? renderPdfToPrintSheets;
  const printSheets = options?.printSheets ?? printSheetsInHost;
  const coordinator = options?.coordinator ?? defaultCoordinator;
  const notifier = options?.notifier ?? defaultNotifier;
  const now = options?.now ?? Date.now;
  const hasUserActivation = options?.hasUserActivation ?? (() => defaultHasUserActivation(host));
  const gestureWindowMs = options?.gestureWindowMs ?? GESTURE_WINDOW_MS;
  const burstWindowMs = options?.burstWindowMs ?? PRINT_BURST_WINDOW_MS;
  const maxPrintsPerWindow = options?.maxPrintsPerWindow ?? MAX_PRINTS_PER_WINDOW;
  const pendingConfirmTimeoutMs = options?.pendingReturnTimeoutMs ?? PENDING_CONFIRM_TIMEOUT_MS;
  const confirmClickGuardMs = options?.confirmClickGuardMs ?? CONFIRM_CLICK_GUARD_MS;
  const appName = editorDisplayName(editorId);

  const detachHostInput = trackHostInput(coordinator, host, now);

  let active = true;
  let currentJobController: AbortController | undefined;
  let pendingHidden: PendingHiddenPayload | undefined;
  let missedPrintNote: MissedPrintNote | undefined;
  let verifiedGestureAt: number | undefined;
  let verifiedGestureHostInputAt = Number.NEGATIVE_INFINITY;
  let recentGuestHintAt: number | undefined;
  let lastRealFocus: Element | null = isRealFocusTarget(
    host.document,
    host.document?.activeElement ?? null,
  )
    ? (host.document?.activeElement ?? null)
    : null;

  const isFrameFocused = () => host.document?.activeElement === frame;

  const syncLastRealFocus = () => {
    const current = host.document?.activeElement ?? null;
    if (isRealFocusTarget(host.document, current)) lastRealFocus = current;
  };

  const onHostFocusIn = () => {
    const current = host.document?.activeElement ?? null;
    if (isRealFocusTarget(host.document, current)) lastRealFocus = current;
    if (current !== frame) verifiedGestureAt = undefined;
  };

  // Clicking into a cross-origin iframe blurs the host window without firing focusin.
  const onHostBlur = () => {
    syncLastRealFocus();
  };

  const isActivationClean = (currentTime: number) => {
    if (coordinator.activationConsumedAt !== undefined) {
      if (
        !hasUserActivation() ||
        currentTime - coordinator.activationConsumedAt >= CHROMIUM_ACTIVATION_MS
      ) {
        coordinator.activationConsumedAt = undefined;
      }
    }
    return (
      isFrameFocused() &&
      hasUserActivation() &&
      coordinator.activationConsumedAt === undefined &&
      currentTime - coordinator.lastHostInputAt >= CHROMIUM_ACTIVATION_MS
    );
  };

  const recordVerifiedGesture = () => {
    const currentTime = now();
    if (!active || !isVisible()) return;
    syncLastRealFocus();
    recentGuestHintAt = currentTime;
    if (!isActivationClean(currentTime)) return;
    verifiedGestureAt = currentTime;
    verifiedGestureHostInputAt = coordinator.lastHostInputAt;
  };

  const restoreFocusTarget = (target: Element | null, fromToastCancel = false) => {
    if (!active || !isVisible()) return;
    const doc = host.document;
    const resolvedTarget = isRealFocusTarget(doc, target)
      ? target
      : isRealFocusTarget(doc, frame)
        ? frame
        : null;
    const current = doc?.activeElement ?? null;
    if (!canRestoreFocus(doc, current, resolvedTarget, fromToastCancel)) return;
    try {
      if (resolvedTarget === frame) {
        frame.focus?.();
        frame.contentWindow?.focus?.();
      } else {
        (resolvedTarget as HTMLElement | null)?.focus?.();
      }
    } catch {
      // Ignore if the previously focused element is no longer focusable.
    }
  };

  const notifyGuestDone = (jobId: number | undefined) => {
    if (jobId === undefined) return;
    try {
      frame.contentWindow?.postMessage({ channel: PRINT_DONE_CHANNEL, jobId }, origin);
    } catch {
      // Frame may already be detached or navigated.
    }
  };

  const showFailure = (
    reason: PrintFailureReason,
    override?: { readonly title: string; readonly description: string },
    bypassThrottle = false,
  ) => {
    if (!isVisible()) return;
    const currentTime = now();
    const recent = (coordinator.recentFailureToastsByEditor.get(editorId) ?? []).filter(
      (entry) => currentTime - entry.at < FAILURE_TOAST_WINDOW_MS,
    );
    if (!bypassThrottle) {
      if (recent.length >= MAX_FAILURE_TOASTS_PER_WINDOW) {
        coordinator.recentFailureToastsByEditor.set(editorId, recent);
        return;
      }
      const sameReasonRecent = recent.some(
        (entry) => entry.reason === reason && currentTime - entry.at < REFUSAL_TOAST_COOLDOWN_MS,
      );
      if (sameReasonRecent) {
        coordinator.recentFailureToastsByEditor.set(editorId, recent);
        return;
      }
    }
    recent.push({ reason, at: currentTime });
    coordinator.recentFailureToastsByEditor.set(editorId, recent);
    const base = failureNotice(reason);
    notifier.showFailure(reason, {
      type: base.type,
      title: override?.title ?? base.title,
      description: override?.description ?? base.description,
    });
  };

  const showExpiredNote = (title: string, bypassThrottle = false) => {
    showFailure(
      "tab-switched",
      {
        title: m(msg("Printing stopped")),
        description: m(msg`"${{ title }}" wasn't printed. Print from ${{ app: appName }} again.`),
      },
      bypassThrottle,
    );
  };

  const showMissedNoteOnReturn = () => {
    const note = missedPrintNote;
    if (!note || !active || !isVisible()) return;
    missedPrintNote = undefined;
    if (note.kind === "expired") {
      showExpiredNote(note.title, true);
      return;
    }
    const base = failureNotice(note.reason);
    showFailure(
      note.reason,
      {
        title: m(msg`Couldn't print "${{ title: note.title }}"`),
        description: base.description,
      },
      true,
    );
  };

  const recordFailure = (title: string, reason: PrintFailureReason) => {
    if (isVisible()) {
      showFailure(reason);
    } else {
      missedPrintNote = { kind: "failed", title, reason };
    }
  };

  const refundBurstEntry = (entry: PrintBurstEntry | undefined) => {
    if (!entry) return;
    const history = coordinator.recentPrintsByEditor.get(editorId);
    if (!history) return;
    const index = history.indexOf(entry);
    if (index >= 0) history.splice(index, 1);
  };

  const releaseJobLock = (controller: AbortController) => {
    if (coordinator.activeController === controller) coordinator.activeController = undefined;
    if (currentJobController === controller) currentJobController = undefined;
  };

  const clearOwnQueuedConfirm = (notify = true) => {
    const index = coordinator.confirmQueue.findIndex((entry) => entry.editorId === editorId);
    if (index < 0) return;
    const [entry] = coordinator.confirmQueue.splice(index, 1);
    if (!entry) return;
    clearTimeout(entry.timer);
    if (notify) entry.cancel();
  };

  const clearOwnConfirm = (notify = true) => {
    clearOwnQueuedConfirm(notify);
    const slot = coordinator.pendingConfirm;
    if (!slot || slot.editorId !== editorId) return;
    coordinator.pendingConfirm = undefined;
    clearTimeout(slot.timer);
    slot.prompt.close();
    if (notify) slot.notifyOldDone();
    drainConfirmQueue(coordinator);
  };

  const clearPendingHidden = (refund = true) => {
    const waiting = pendingHidden;
    if (!waiting) return;
    pendingHidden = undefined;
    clearTimeout(waiting.timer);
    if (waiting.kind === "prepared" && refund) refundBurstEntry(waiting.burstEntry);
    notifyGuestDone(waiting.jobId);
  };

  const holdWhileHidden = (
    payload:
      | {
          readonly kind: "prepared";
          readonly jobId: number | undefined;
          readonly title: string;
          readonly paper: PrintPaper;
          readonly sheets: readonly PrintableSheet[];
          readonly burstEntry: PrintBurstEntry | undefined;
        }
      | {
          readonly kind: "request";
          readonly jobId: number | undefined;
          readonly request: PrintRequest;
        },
  ) => {
    clearPendingHidden(true);
    const title = payload.kind === "prepared" ? payload.title : payload.request.title;
    const timer = setTimeout(() => {
      clearPendingHidden(true);
      missedPrintNote = { kind: "expired", title };
    }, pendingConfirmTimeoutMs);
    pendingHidden = { ...payload, timer };
  };

  const offerConfirmNotice = (
    jobId: number | undefined,
    docTitle: string,
    expiredSlowExport: boolean,
    onConfirm: () => void,
    onReject = () => notifyGuestDone(jobId),
  ) => {
    const showNow = () => {
      if (!active || !isVisible()) {
        onReject();
        return;
      }
      const noticeTitle = m(msg`Print "${{ title: docTitle }}" from ${{ app: appName }}?`);
      const noticeDescription = expiredSlowExport
        ? m(msg("Preparing took over a minute. Click Print to continue."))
        : m(msg("Click Print to open the print dialog."));

      const handleConfirmClick = () => {
        const slot = coordinator.pendingConfirm;
        if (!slot || slot.editorId !== editorId || slot.jobId !== jobId) return false;
        if (now() - slot.shownAt < confirmClickGuardMs) return false;
        coordinator.pendingConfirm = undefined;
        clearTimeout(slot.timer);
        slot.prompt.close();
        if (!active || !isVisible()) {
          onReject();
          drainConfirmQueue(coordinator);
          return true;
        }
        onConfirm();
        drainConfirmQueue(coordinator);
        return true;
      };
      const handleDismiss = () => {
        const slot = coordinator.pendingConfirm;
        if (!slot || slot.editorId !== editorId || slot.jobId !== jobId) return;
        coordinator.pendingConfirm = undefined;
        clearTimeout(slot.timer);
        slot.prompt.close();
        onReject();
        restoreFocusTarget(lastRealFocus, true);
        drainConfirmQueue(coordinator);
      };
      const handleExpire = () => {
        const slot = coordinator.pendingConfirm;
        if (!slot || slot.editorId !== editorId || slot.jobId !== jobId) return;
        coordinator.pendingConfirm = undefined;
        slot.prompt.close();
        onReject();
        if (isVisible()) {
          showExpiredNote(docTitle);
        } else {
          missedPrintNote = { kind: "expired", title: docTitle };
        }
        drainConfirmQueue(coordinator);
      };

      const existing = coordinator.pendingConfirm;
      const timer = setTimeout(handleExpire, pendingConfirmTimeoutMs);
      if (existing && existing.editorId === editorId) {
        clearTimeout(existing.timer);
        existing.notifyOldDone();
        existing.jobId = jobId;
        existing.title = docTitle;
        existing.shownAt = now();
        existing.timer = timer;
        existing.notifyOldDone = onReject;
        existing.onExpire = handleExpire;
        existing.prompt.update(noticeTitle, noticeDescription, handleConfirmClick, handleDismiss);
        return;
      }

      const prompt = notifier.offerPrintConfirm(
        noticeTitle,
        noticeDescription,
        handleConfirmClick,
        handleDismiss,
      );
      coordinator.pendingConfirm = {
        editorId,
        jobId,
        title: docTitle,
        shownAt: now(),
        timer,
        prompt,
        notifyOldDone: onReject,
        onExpire: handleExpire,
      };
    };

    const existing = coordinator.pendingConfirm;
    if (existing && existing.editorId !== editorId) {
      // Queue this app's notice behind the active one instead of pushing it out or dropping it.
      clearOwnQueuedConfirm(true);
      const timer = setTimeout(() => {
        clearOwnQueuedConfirm(true);
        if (isVisible()) showExpiredNote(docTitle);
        else missedPrintNote = { kind: "expired", title: docTitle };
      }, pendingConfirmTimeoutMs);
      coordinator.confirmQueue.push({
        editorId,
        jobId,
        title: docTitle,
        timer,
        show: showNow,
        cancel: onReject,
      });
      return;
    }

    showNow();
  };

  const runPrintDialog = async (
    jobId: number | undefined,
    title: string,
    paper: PrintPaper,
    sheets: readonly PrintableSheet[],
    controller: AbortController,
    progress: ReturnType<PrintNotifier["startProgress"]>,
    burstEntry: PrintBurstEntry | undefined,
    initialFocusTarget: Element | null,
    confirmedFromNotice = false,
  ) => {
    let handedOffToHidden = false;
    let dialogOpenNotice: { readonly close: () => void } | undefined;
    syncLastRealFocus();
    let focusBeforeDialog: Element | null = lastRealFocus ?? initialFocusTarget;
    let cancelledFromToast = false;
    try {
      await printSheets(host.document, title, paper, sheets, {
        signal: controller.signal,
        coordinator,
        isVisible,
        onBeforePrintDialog: () => {
          const current = host.document?.activeElement ?? null;
          if (isRealFocusTarget(host.document, current)) {
            focusBeforeDialog = current;
            lastRealFocus = current;
          }
          progress.close();
        },
        onWaitingForAfterPrint: () => {
          dialogOpenNotice = notifier.showDialogOpen(() => {
            cancelledFromToast = true;
            refundBurstEntry(burstEntry);
            releaseJobLock(controller);
            controller.abort();
          });
        },
      });
    } catch (error) {
      if (
        isPrintJobFailure(error) &&
        error.reason === "tab-switched" &&
        active &&
        !controller.signal.aborted &&
        !isVisible()
      ) {
        handedOffToHidden = true;
        progress.close();
        releaseJobLock(controller);
        holdWhileHidden({ kind: "prepared", jobId, title, paper, sheets, burstEntry });
        return;
      }
      progress.close();
      if (controller.signal.aborted || (isPrintJobFailure(error) && error.reason === "cancelled")) {
        refundBurstEntry(burstEntry);
        return;
      }
      const reason =
        isPrintJobFailure(error) && error.reason !== "cancelled" ? error.reason : "print-failed";
      recordFailure(title, reason);
    } finally {
      dialogOpenNotice?.close();
      if (!handedOffToHidden) {
        progress.close();
        releaseJobLock(controller);
        notifyGuestDone(jobId);
        restoreFocusTarget(
          cancelledFromToast ? lastRealFocus : focusBeforeDialog,
          cancelledFromToast || confirmedFromNotice,
        );
      }
    }
  };

  const startAuthorizedPrint = (
    jobId: number | undefined,
    request: PrintRequest,
    opts: { readonly confirmed: boolean },
  ) => {
    if (coordinator.activeController || coordinator.activePrint) {
      notifyGuestDone(jobId);
      showFailure("busy");
      return;
    }

    let burstEntry: PrintBurstEntry | undefined;
    if (!opts.confirmed) {
      const currentTime = now();
      const history = (coordinator.recentPrintsByEditor.get(editorId) ?? []).filter(
        (entry) => currentTime - entry.at < burstWindowMs,
      );
      if (history.length >= maxPrintsPerWindow) {
        coordinator.recentPrintsByEditor.set(editorId, history);
        notifyGuestDone(jobId);
        showFailure("rate-limited");
        return;
      }
      burstEntry = { at: currentTime };
      history.push(burstEntry);
      coordinator.recentPrintsByEditor.set(editorId, history);
    }

    clearPendingHidden(true);
    clearOwnConfirm(true);
    syncLastRealFocus();
    const initialFocus = lastRealFocus;
    const controller = new AbortController();
    coordinator.activeController = controller;
    currentJobController = controller;
    const progress = notifier.startProgress(() => {
      refundBurstEntry(burstEntry);
      releaseJobLock(controller);
      controller.abort();
      progress.close();
      restoreFocusTarget(lastRealFocus, true);
    });

    void (async () => {
      let handedOffToHidden = false;
      let dialogStarted = false;
      try {
        const prepared =
          request.kind === "pdf"
            ? await renderPdf(request.bytes, {
                signal: controller.signal,
                onProgress: (page, total) => {
                  if (total > 1) {
                    progress.update(m(msg`Preparing page ${{ page }} of ${{ total }}…`));
                  }
                },
              })
            : { paper: request.paper, sheets: request.sheets };

        if (!active || controller.signal.aborted) {
          refundBurstEntry(burstEntry);
          return;
        }

        if (!isVisible()) {
          handedOffToHidden = true;
          progress.close();
          releaseJobLock(controller);
          holdWhileHidden({
            kind: "prepared",
            jobId,
            title: request.title,
            paper: prepared.paper,
            sheets: prepared.sheets,
            burstEntry,
          });
          return;
        }

        dialogStarted = true;
        await runPrintDialog(
          jobId,
          request.title,
          prepared.paper,
          prepared.sheets,
          controller,
          progress,
          burstEntry,
          initialFocus,
          opts.confirmed,
        );
      } catch (error) {
        progress.close();
        if (
          controller.signal.aborted ||
          (isPrintJobFailure(error) && error.reason === "cancelled")
        ) {
          refundBurstEntry(burstEntry);
        } else {
          const reason =
            isPrintJobFailure(error) && error.reason !== "cancelled"
              ? error.reason
              : "print-failed";
          recordFailure(request.title, reason);
        }
      } finally {
        if (!handedOffToHidden && !dialogStarted) {
          progress.close();
          releaseJobLock(controller);
          notifyGuestDone(jobId);
        }
      }
    })();
  };

  const onVisible = () => {
    if (!active || !isVisible()) return;
    showMissedNoteOnReturn();
    if (!pendingHidden) return;
    const waiting = pendingHidden;
    pendingHidden = undefined;
    clearTimeout(waiting.timer);

    if (waiting.kind === "prepared") {
      offerConfirmNotice(
        waiting.jobId,
        waiting.title,
        false,
        () => {
          if (coordinator.activeController || coordinator.activePrint) {
            refundBurstEntry(waiting.burstEntry);
            notifyGuestDone(waiting.jobId);
            showFailure("busy");
            return;
          }
          const controller = new AbortController();
          coordinator.activeController = controller;
          currentJobController = controller;
          const progress = notifier.startProgress(() => {
            refundBurstEntry(waiting.burstEntry);
            releaseJobLock(controller);
            controller.abort();
            progress.close();
            restoreFocusTarget(lastRealFocus, true);
          });
          void runPrintDialog(
            waiting.jobId,
            waiting.title,
            waiting.paper,
            waiting.sheets,
            controller,
            progress,
            waiting.burstEntry,
            lastRealFocus,
            true,
          );
        },
        () => {
          refundBurstEntry(waiting.burstEntry);
          notifyGuestDone(waiting.jobId);
        },
      );
      return;
    }

    offerConfirmNotice(waiting.jobId, waiting.request.title, false, () => {
      startAuthorizedPrint(waiting.jobId, waiting.request, {
        confirmed: true,
      });
    });
  };

  const onHidden = () => {
    verifiedGestureAt = undefined;
    // Save a lightweight note if this app still had an unanswered Print notice (shown or queued).
    const ownShown =
      coordinator.pendingConfirm?.editorId === editorId ? coordinator.pendingConfirm : undefined;
    const ownQueued = coordinator.confirmQueue.find((entry) => entry.editorId === editorId);
    const dismissedTitle = ownShown?.title ?? ownQueued?.title;
    if (dismissedTitle) {
      missedPrintNote = { kind: "expired", title: dismissedTitle };
    }
    clearOwnConfirm(true);
  };

  const onMessage = (event: MessageEvent) => {
    if (!active || event.source !== frame.contentWindow || event.origin !== origin) return;
    const raw = event.data as { readonly channel?: unknown } | null;
    if (raw && typeof raw === "object" && raw.channel === PRINT_GESTURE_CHANNEL) {
      recordVerifiedGesture();
      return;
    }
    const parsed = parsePrintMessage(editorId, event.data);
    if (!parsed) return;

    if (!isVisible()) {
      const currentTime = now();
      const hintAt = recentGuestHintAt;
      recentGuestHintAt = undefined;
      verifiedGestureAt = undefined;
      if (hintAt !== undefined) {
        if (!parsed.ok) {
          missedPrintNote = { kind: "failed", title: appName, reason: parsed.reason };
        } else if (currentTime - hintAt <= gestureWindowMs) {
          holdWhileHidden({ kind: "request", jobId: parsed.jobId, request: parsed.request });
          return;
        } else {
          missedPrintNote = { kind: "expired", title: parsed.request.title };
        }
      }
      notifyGuestDone(parsed.jobId);
      return;
    }

    syncLastRealFocus();

    if (!parsed.ok) {
      verifiedGestureAt = undefined;
      recentGuestHintAt = undefined;
      notifyGuestDone(parsed.jobId);
      showFailure(parsed.reason);
      return;
    }

    if (coordinator.activeController || coordinator.activePrint) {
      notifyGuestDone(parsed.jobId);
      showFailure("busy");
      return;
    }

    const currentTime = now();
    const cleanNow = isActivationClean(currentTime);
    const hasUnbrokenStoredGesture =
      verifiedGestureAt !== undefined &&
      isFrameFocused() &&
      coordinator.lastHostInputAt <= verifiedGestureHostInputAt;
    const hasCapturedGesture =
      hasUnbrokenStoredGesture && currentTime - verifiedGestureAt! <= gestureWindowMs;
    const isExpiredSlowExport =
      !cleanNow && hasUnbrokenStoredGesture && currentTime - verifiedGestureAt! > gestureWindowMs;

    if (cleanNow || hasCapturedGesture) {
      // Consume the click immediately in the shared coordinator so reloads and other apps cannot reuse it.
      verifiedGestureAt = undefined;
      recentGuestHintAt = undefined;
      if (hasUserActivation()) coordinator.activationConsumedAt = currentTime;
      startAuthorizedPrint(parsed.jobId, parsed.request, { confirmed: false });
      return;
    }

    // Anything unclear asks via one-click Print notice naming the app and document.
    verifiedGestureAt = undefined;
    recentGuestHintAt = undefined;
    offerConfirmNotice(parsed.jobId, parsed.request.title, isExpiredSlowExport, () => {
      startAuthorizedPrint(parsed.jobId, parsed.request, {
        confirmed: true,
      });
    });
  };

  host.addEventListener("focusin", onHostFocusIn, { capture: true, passive: true });
  host.addEventListener("blur", onHostBlur, { passive: true });
  host.addEventListener("message", onMessage);
  return {
    onVisible,
    onHidden,
    disconnect: () => {
      active = false;
      detachHostInput();
      host.removeEventListener("focusin", onHostFocusIn, { capture: true });
      host.removeEventListener("blur", onHostBlur);
      host.removeEventListener("message", onMessage);
      verifiedGestureAt = undefined;
      recentGuestHintAt = undefined;
      missedPrintNote = undefined;
      clearOwnConfirm(true);
      clearPendingHidden(true);
      const controller = currentJobController;
      if (controller) {
        releaseJobLock(controller);
        controller.abort();
      }
    },
  };
}
