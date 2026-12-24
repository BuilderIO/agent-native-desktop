const PRINT_CHANNEL = "artcraft:print";
const PRINT_EDITORS = new Set(["wordcraft", "gridcraft", "pdfcraft"]);
const PDF_PRINT_EDITORS = new Set(["wordcraft", "gridcraft"]);
const MAX_PDF_BYTES = 64 * 1024 * 1024;
const MAX_SHEET_BYTES = 256 * 1024 * 1024;
const MAX_PRINT_PAGES = 1000;
const MAX_SHEET_PT = 14_400;
const MIN_SHEET_PT = 1;
const MIN_DPI = 72;
// Stay under pdfDocument.ts's 32 MiB canvasMaxAreaInBytes (8,388,608 RGBA pixels).
const MAX_RENDER_PIXELS = 8_000_000;
const MAX_TITLE_CHARS = 120;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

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

export function parsePrintRequest(editorId: string, data: unknown): PrintRequest | undefined {
  if (!isPrintableEditor(editorId) || !data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  if (record.channel !== PRINT_CHANNEL) return undefined;
  const title = sanitizeTitle(record.title, editorId);

  if (record.kind === "pdf") {
    if (!PDF_PRINT_EDITORS.has(editorId)) return undefined;
    const bytes = toBytes(record.bytes);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_PDF_BYTES) return undefined;
    if (!hasMagic(bytes, PDF_MAGIC)) return undefined;
    return {
      kind: "pdf",
      title,
      bytes: bytes.buffer,
    };
  }

  if (record.kind === "sheets") {
    if (editorId !== "pdfcraft") return undefined;
    if (!isValidPt(record.paperWidthPt) || !isValidPt(record.paperHeightPt)) return undefined;
    if (
      !Array.isArray(record.sheets) ||
      record.sheets.length === 0 ||
      record.sheets.length > MAX_PRINT_PAGES
    ) {
      return undefined;
    }
    const sheets: PrintableSheet[] = [];
    let totalBytes = 0;
    for (const item of record.sheets) {
      if (!item || typeof item !== "object") return undefined;
      const candidate = item as Record<string, unknown>;
      if (
        !isValidPt(candidate.widthPt) ||
        !isValidPt(candidate.heightPt) ||
        typeof candidate.turned !== "boolean"
      ) {
        return undefined;
      }
      const png = toBytes(candidate.png);
      if (!png || !hasMagic(png, PNG_MAGIC)) return undefined;
      totalBytes += png.byteLength;
      if (totalBytes > MAX_SHEET_BYTES) return undefined;
      sheets.push({
        widthPt: candidate.widthPt,
        heightPt: candidate.heightPt,
        turned: candidate.turned,
        png,
      });
    }
    return {
      kind: "sheets",
      title,
      paper: { widthPt: record.paperWidthPt, heightPt: record.paperHeightPt },
      sheets,
    };
  }

  return undefined;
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
  const base = sheets.length <= 100 ? 300 : sheets.length <= 300 ? 200 : 150;
  return sheets.map(({ widthPt, heightPt }) => {
    const squareInches = (widthPt / 72) * (heightPt / 72);
    const cap = Math.sqrt(MAX_RENDER_PIXELS / squareInches);
    const dpi = Number.isFinite(cap) ? Math.min(base, cap) : base;
    return Math.max(MIN_DPI, dpi);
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
    } else if (sameSize({ widthPt: sheet.heightPt, heightPt: sheet.widthPt }, paper)) {
      body += `<div class="turned"><img alt="" src="${src}"></div>`;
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

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Failed to encode print page.");
  return new Uint8Array(await blob.arrayBuffer());
}

async function renderPdfToPrintSheets(
  bytes: ArrayBuffer,
): Promise<{ readonly paper: PrintPaper; readonly sheets: readonly PrintableSheet[] }> {
  const { openPdf } = await import("../files/pdfDocument");
  const task = openPdf(bytes);
  try {
    const pdf = await task.promise;
    if (pdf.numPages < 1 || pdf.numPages > MAX_PRINT_PAGES) {
      throw new Error(`Unsupported page count: ${pdf.numPages}`);
    }
    const sizes: PrintPaper[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const natural = page.getViewport({ scale: 1 });
        sizes.push({
          widthPt: Math.min(MAX_SHEET_PT, Math.max(MIN_SHEET_PT, natural.width)),
          heightPt: Math.min(MAX_SHEET_PT, Math.max(MIN_SHEET_PT, natural.height)),
        });
      } finally {
        page.cleanup();
      }
    }
    const dpis = planPdfPrintDpi(sizes);
    const sheets: PrintableSheet[] = [];
    let totalBytes = 0;
    const canvas = document.createElement("canvas");
    for (let index = 0; index < sizes.length; index++) {
      const page = await pdf.getPage(index + 1);
      try {
        const scale = dpis[index]! / 72;
        const viewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Print canvas unavailable.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({
          canvas,
          canvasContext: context,
          viewport,
          background: "white",
          intent: "print",
        }).promise;
        const png = await canvasToPng(canvas);
        totalBytes += png.byteLength;
        if (totalBytes > MAX_SHEET_BYTES)
          throw new Error("Rendered print job exceeded size limit.");
        sheets.push({
          widthPt: sizes[index]!.widthPt,
          heightPt: sizes[index]!.heightPt,
          turned: false,
          png,
        });
      } finally {
        page.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    return { paper: sizes[0]!, sheets };
  } finally {
    await task.destroy();
  }
}

interface ActivePrint {
  cleanup: () => void;
}

let activePrint: ActivePrint | undefined;
let printing = false;

function clearActivePrint() {
  const current = activePrint;
  activePrint = undefined;
  current?.cleanup();
}

export async function printSheetsInHost(
  doc: Document,
  title: string,
  paper: PrintPaper,
  sheets: readonly PrintableSheet[],
): Promise<void> {
  clearActivePrint();
  const body = doc.body;
  if (!body) throw new Error("No host document body.");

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
    if (activePrint?.cleanup === cleanup) activePrint = undefined;
  };
  activePrint = { cleanup };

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
      frame.addEventListener("error", () => reject(new Error("Print frame failed to load.")), {
        once: true,
      });
    });
    frame.srcdoc = html;
    body.appendChild(frame);
    await loaded;

    const contentWindow = frame.contentWindow;
    const contentDoc = frame.contentDocument;
    if (!contentWindow || !contentDoc) throw new Error("Print frame unavailable.");

    for (const img of Array.from(contentDoc.images)) {
      if (typeof img.decode === "function") await img.decode();
    }

    contentWindow.addEventListener("afterprint", cleanup, { once: true });
    contentWindow.focus();
    contentWindow.print();
  } catch (error) {
    cleanup();
    throw error;
  }
}

export interface ConnectEditorPrintOptions {
  readonly renderPdf?: typeof renderPdfToPrintSheets;
  readonly printSheets?: typeof printSheetsInHost;
}

export function connectEditorPrint(
  host: Window,
  frame: HTMLIFrameElement,
  editorId: string,
  origin: string,
  isVisible: () => boolean,
  options?: ConnectEditorPrintOptions,
): () => void {
  if (!isPrintableEditor(editorId)) return () => {};
  const renderPdf = options?.renderPdf ?? renderPdfToPrintSheets;
  const printSheets = options?.printSheets ?? printSheetsInHost;
  let active = true;

  const onMessage = (event: MessageEvent) => {
    if (
      !active ||
      printing ||
      event.source !== frame.contentWindow ||
      event.origin !== origin ||
      !isVisible()
    ) {
      return;
    }
    const request = parsePrintRequest(editorId, event.data);
    if (!request) return;
    printing = true;
    void (async () => {
      try {
        const prepared =
          request.kind === "pdf"
            ? await renderPdf(request.bytes)
            : { paper: request.paper, sheets: request.sheets };
        if (!active || !isVisible()) return;
        await printSheets(host.document, request.title, prepared.paper, prepared.sheets);
      } catch {
        // Malformed or cancelled print jobs fail silently rather than interrupting the editor.
      } finally {
        printing = false;
      }
    })();
  };

  host.addEventListener("message", onMessage);
  return () => {
    active = false;
    host.removeEventListener("message", onMessage);
  };
}
