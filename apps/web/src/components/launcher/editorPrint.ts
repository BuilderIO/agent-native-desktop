import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { toastManager } from "../ui/toast";

const PRINT_CHANNEL = "artcraft:print";
const PRINT_DONE_CHANNEL = "artcraft:print:done";
const PRINT_GESTURE_CHANNEL = "artcraft:print:gesture";
const PRINT_EDITORS = new Set(["wordcraft", "gridcraft", "pdfcraft"]);
const PDF_PRINT_EDITORS = new Set(["wordcraft", "gridcraft"]);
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
const PENDING_RETURN_TIMEOUT_MS = 60_000;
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
  | "not-activated"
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
  const cleaned = value
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, MAX_TITLE_CHARS);
  return cleaned || fallback;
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

  const title = sanitizeTitle(record.title, editorId);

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

export interface PrintCoordinator {
  activeController: AbortController | undefined;
  activePrint: ActivePrint | undefined;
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
    recentPrintsByEditor: new Map(),
    recentFailureToastsByEditor: new Map(),
  };
}

const defaultCoordinator = createPrintCoordinator();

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
    const finished = Promise.withResolvers<void>();
    const onBeforePrint = () => {
      sawBeforePrint = true;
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

    options?.onBeforePrintDialog?.();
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
    case "not-activated":
      return {
        type: "info",
        title: m(msg("Printing was blocked")),
        description: m(msg("Start printing from the app's menu or keyboard shortcut.")),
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
    readonly markReadyOnReturn: (onCancel: () => void) => void;
    readonly resumePreparing: (onCancel: () => void) => void;
    readonly close: () => void;
  };
  readonly showDialogOpen: (onCancel: () => void) => {
    readonly close: () => void;
  };
  readonly offerSlowExportPrint: (
    onPrint: () => void,
    onDismiss: () => void,
  ) => {
    readonly close: () => void;
  };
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
    const id = toastManager.add({
      type: "loading",
      title: m(msg("Preparing to print")),
      description: m(msg("Getting your document ready…")),
      timeout: 0,
      actionProps: {
        children: cancelLabel,
        onClick: onCancel,
      },
      data: {
        onClose: onCancel,
      },
    });
    return {
      update: (description) => {
        if (closed) return;
        toastManager.update(id, { description });
      },
      markReadyOnReturn: (cancelPending) => {
        if (closed) return;
        toastManager.update(id, {
          type: "info",
          title: m(msg("Document ready to print")),
          description: m(msg("Switch back to this tab to open the print dialog.")),
          timeout: 0,
          actionProps: {
            children: cancelLabel,
            onClick: cancelPending,
          },
          data: {
            onClose: cancelPending,
          },
        });
      },
      resumePreparing: (cancelResumed) => {
        if (closed) return;
        toastManager.update(id, {
          type: "loading",
          title: m(msg("Preparing to print")),
          description: m(msg("Getting your document ready…")),
          timeout: 0,
          actionProps: {
            children: cancelLabel,
            onClick: cancelResumed,
          },
          data: {
            onClose: cancelResumed,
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
  showDialogOpen: (onCancel) => {
    const cancelLabel = m(msg({ context: "verb, cancels a print job" })`Cancel`);
    let closed = false;
    const id = toastManager.add({
      type: "info",
      title: m(msg("Print dialog is open")),
      description: m(msg("Finish printing, or cancel if the dialog already closed.")),
      timeout: 0,
      actionProps: {
        children: cancelLabel,
        onClick: () => {
          closed = true;
          toastManager.close(id);
          onCancel();
        },
      },
      data: {
        onClose: onCancel,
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
  offerSlowExportPrint: (onPrint, onDismiss) => {
    let closed = false;
    const id = toastManager.add({
      type: "info",
      title: m(msg("Document took too long to prepare")),
      description: m(msg("Preparing took over a minute. Click Print to continue.")),
      timeout: 0,
      actionProps: {
        children: m(msg({ context: "verb, opens the print dialog" })`Print`),
        onClick: () => {
          closed = true;
          toastManager.close(id);
          onPrint();
        },
      },
      data: {
        onClose: onDismiss,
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
};

function defaultHasUserActivation(host: Window): boolean {
  const activation = (
    host.navigator as { readonly userActivation?: { readonly isActive: boolean } } | undefined
  )?.userActivation;
  return activation ? activation.isActive : true;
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
}

export interface EditorPrintHandle {
  readonly disconnect: () => void;
  readonly onVisible: () => void;
  readonly onHidden: () => void;
  readonly authorizeMenuPrint: () => void;
}

interface PendingReturnPrint {
  readonly jobId: number | undefined;
  readonly title: string;
  readonly paper: PrintPaper;
  readonly sheets: readonly PrintableSheet[];
  readonly progress: ReturnType<PrintNotifier["startProgress"]>;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly burstEntry: PrintBurstEntry;
}

interface PendingSlowExport {
  readonly jobId: number | undefined;
  readonly request: PrintRequest;
  readonly prompt: ReturnType<PrintNotifier["offerSlowExportPrint"]>;
  readonly timer: ReturnType<typeof setTimeout>;
}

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
      authorizeMenuPrint: () => {},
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
  const pendingReturnTimeoutMs = options?.pendingReturnTimeoutMs ?? PENDING_RETURN_TIMEOUT_MS;

  let active = true;
  let currentJobController: AbortController | undefined;
  let pendingReturn: PendingReturnPrint | undefined;
  let pendingSlowExport: PendingSlowExport | undefined;
  let verifiedGestureAt: number | undefined;
  let menuPrintGrantAt: number | undefined;
  let activationConsumedAt: number | undefined;

  const isFrameFocused = () => host.document?.activeElement === frame;

  const syncActivationState = () => {
    if (activationConsumedAt === undefined) return;
    if (!hasUserActivation() || now() - activationConsumedAt >= CHROMIUM_ACTIVATION_MS) {
      activationConsumedAt = undefined;
    }
  };

  const hasFreshUserActivation = () => {
    syncActivationState();
    return hasUserActivation() && activationConsumedAt === undefined;
  };

  const recordVerifiedGesture = () => {
    if (!active || !isVisible() || !isFrameFocused() || !hasFreshUserActivation()) return;
    verifiedGestureAt = now();
  };

  const restoreEditorFocus = () => {
    if (!active || !isVisible()) return;
    try {
      frame.focus?.();
      frame.contentWindow?.focus?.();
    } catch {
      // Ignore if the editor iframe is detached.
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

  const showFailure = (reason: PrintFailureReason) => {
    if (!isVisible()) return;
    const currentTime = now();
    const recent = (coordinator.recentFailureToastsByEditor.get(editorId) ?? []).filter(
      (entry) => currentTime - entry.at < FAILURE_TOAST_WINDOW_MS,
    );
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
    recent.push({ reason, at: currentTime });
    coordinator.recentFailureToastsByEditor.set(editorId, recent);
    notifier.showFailure(reason, failureNotice(reason));
  };

  const refundBurstEntry = (entry: PrintBurstEntry) => {
    const history = coordinator.recentPrintsByEditor.get(editorId);
    if (!history) return;
    const index = history.indexOf(entry);
    if (index >= 0) history.splice(index, 1);
  };

  const releaseJobLock = (controller: AbortController) => {
    if (coordinator.activeController === controller) coordinator.activeController = undefined;
    if (currentJobController === controller) currentJobController = undefined;
  };

  const clearPendingSlowExport = () => {
    const waiting = pendingSlowExport;
    if (!waiting) return;
    pendingSlowExport = undefined;
    clearTimeout(waiting.timer);
    waiting.prompt.close();
    notifyGuestDone(waiting.jobId);
  };

  const clearPendingReturn = (refund = true) => {
    const waiting = pendingReturn;
    if (!waiting) return;
    pendingReturn = undefined;
    clearTimeout(waiting.timer);
    waiting.progress.close();
    if (refund) refundBurstEntry(waiting.burstEntry);
    notifyGuestDone(waiting.jobId);
  };

  const holdForTabReturn = (
    jobId: number | undefined,
    title: string,
    paper: PrintPaper,
    sheets: readonly PrintableSheet[],
    progress: ReturnType<PrintNotifier["startProgress"]>,
    burstEntry: PrintBurstEntry,
  ) => {
    const timer = setTimeout(() => {
      clearPendingReturn(true);
    }, pendingReturnTimeoutMs);
    pendingReturn = {
      jobId,
      title,
      paper,
      sheets,
      progress,
      timer,
      burstEntry,
    };
    progress.markReadyOnReturn(() => clearPendingReturn(true));
  };

  const runPrintDialog = async (
    jobId: number | undefined,
    title: string,
    paper: PrintPaper,
    sheets: readonly PrintableSheet[],
    controller: AbortController,
    progress: ReturnType<PrintNotifier["startProgress"]>,
    burstEntry: PrintBurstEntry,
  ) => {
    let handedOffToReturn = false;
    let dialogOpenNotice: { readonly close: () => void } | undefined;
    try {
      await printSheets(host.document, title, paper, sheets, {
        signal: controller.signal,
        coordinator,
        isVisible,
        onBeforePrintDialog: () => progress.close(),
        onWaitingForAfterPrint: () => {
          dialogOpenNotice = notifier.showDialogOpen(() => {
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
        handedOffToReturn = true;
        releaseJobLock(controller);
        holdForTabReturn(jobId, title, paper, sheets, progress, burstEntry);
        return;
      }
      progress.close();
      if (controller.signal.aborted || (isPrintJobFailure(error) && error.reason === "cancelled")) {
        refundBurstEntry(burstEntry);
        return;
      }
      const reason =
        isPrintJobFailure(error) && error.reason !== "cancelled" ? error.reason : "print-failed";
      showFailure(reason);
    } finally {
      dialogOpenNotice?.close();
      if (!handedOffToReturn) {
        progress.close();
        releaseJobLock(controller);
        notifyGuestDone(jobId);
        restoreEditorFocus();
      }
    }
  };

  const startAuthorizedPrint = (jobId: number | undefined, request: PrintRequest) => {
    if (coordinator.activeController || coordinator.activePrint) {
      notifyGuestDone(jobId);
      showFailure("busy");
      return;
    }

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
    const burstEntry: PrintBurstEntry = { at: currentTime };
    history.push(burstEntry);
    coordinator.recentPrintsByEditor.set(editorId, history);

    clearPendingReturn();
    clearPendingSlowExport();
    const controller = new AbortController();
    coordinator.activeController = controller;
    currentJobController = controller;
    const progress = notifier.startProgress(() => {
      refundBurstEntry(burstEntry);
      releaseJobLock(controller);
      controller.abort();
      progress.close();
    });

    void (async () => {
      let handedOffToReturn = false;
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
          handedOffToReturn = true;
          releaseJobLock(controller);
          holdForTabReturn(
            jobId,
            request.title,
            prepared.paper,
            prepared.sheets,
            progress,
            burstEntry,
          );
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
          showFailure(reason);
        }
      } finally {
        if (!handedOffToReturn && !dialogStarted) {
          progress.close();
          releaseJobLock(controller);
          notifyGuestDone(jobId);
        }
      }
    })();
  };

  const holdSlowExport = (jobId: number | undefined, request: PrintRequest) => {
    clearPendingSlowExport();
    const timer = setTimeout(() => {
      clearPendingSlowExport();
    }, pendingReturnTimeoutMs);
    const prompt = notifier.offerSlowExportPrint(
      () => {
        if (!pendingSlowExport || pendingSlowExport.jobId !== jobId) return;
        const ready = pendingSlowExport;
        pendingSlowExport = undefined;
        clearTimeout(ready.timer);
        if (!active || !isVisible()) {
          notifyGuestDone(ready.jobId);
          return;
        }
        startAuthorizedPrint(ready.jobId, ready.request);
      },
      () => {
        clearPendingSlowExport();
      },
    );
    pendingSlowExport = { jobId, request, prompt, timer };
  };

  const onVisible = () => {
    if (!active || !isVisible() || !pendingReturn) return;
    const waiting = pendingReturn;
    pendingReturn = undefined;
    clearTimeout(waiting.timer);
    if (coordinator.activeController || coordinator.activePrint) {
      waiting.progress.close();
      refundBurstEntry(waiting.burstEntry);
      notifyGuestDone(waiting.jobId);
      showFailure("busy");
      return;
    }
    const controller = new AbortController();
    coordinator.activeController = controller;
    currentJobController = controller;
    waiting.progress.resumePreparing(() => {
      refundBurstEntry(waiting.burstEntry);
      releaseJobLock(controller);
      controller.abort();
      waiting.progress.close();
    });
    void runPrintDialog(
      waiting.jobId,
      waiting.title,
      waiting.paper,
      waiting.sheets,
      controller,
      waiting.progress,
      waiting.burstEntry,
    );
  };

  const onHidden = () => {
    verifiedGestureAt = undefined;
    menuPrintGrantAt = undefined;
    clearPendingSlowExport();
  };

  const authorizeMenuPrint = () => {
    if (!active || !isVisible()) return;
    menuPrintGrantAt = now();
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
      verifiedGestureAt = undefined;
      menuPrintGrantAt = undefined;
      notifyGuestDone(parsed.jobId);
      return;
    }

    if (!parsed.ok) {
      notifyGuestDone(parsed.jobId);
      showFailure(parsed.reason);
      return;
    }

    if (coordinator.activeController || coordinator.activePrint) {
      notifyGuestDone(parsed.jobId);
      showFailure("busy");
      return;
    }

    syncActivationState();
    const currentTime = now();
    const hasMenuGrant =
      menuPrintGrantAt !== undefined && currentTime - menuPrintGrantAt <= gestureWindowMs;
    const hasCapturedGesture =
      verifiedGestureAt !== undefined && currentTime - verifiedGestureAt <= gestureWindowMs;
    const hasLiveGesture = isFrameFocused() && hasFreshUserActivation();
    const isExpiredSlowExport =
      !hasMenuGrant &&
      !hasCapturedGesture &&
      !hasLiveGesture &&
      verifiedGestureAt !== undefined &&
      currentTime - verifiedGestureAt > gestureWindowMs;

    if (isExpiredSlowExport) {
      verifiedGestureAt = undefined;
      holdSlowExport(parsed.jobId, parsed.request);
      return;
    }

    if (!hasMenuGrant && !hasCapturedGesture && !hasLiveGesture) {
      notifyGuestDone(parsed.jobId);
      showFailure("not-activated");
      return;
    }

    // Consume the click immediately so Chromium's remaining transient activation cannot open a second print.
    verifiedGestureAt = undefined;
    menuPrintGrantAt = undefined;
    if (hasUserActivation()) activationConsumedAt = currentTime;

    startAuthorizedPrint(parsed.jobId, parsed.request);
  };

  host.addEventListener("message", onMessage);
  return {
    onVisible,
    onHidden,
    authorizeMenuPrint,
    disconnect: () => {
      active = false;
      host.removeEventListener("message", onMessage);
      verifiedGestureAt = undefined;
      menuPrintGrantAt = undefined;
      clearPendingSlowExport();
      clearPendingReturn();
      const controller = currentJobController;
      if (controller) {
        releaseJobLock(controller);
        controller.abort();
      }
    },
  };
}
