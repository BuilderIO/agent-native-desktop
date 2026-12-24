export const PRINT_CHANNEL = "artcraft:print";

export const PRINT_EDITORS = ["wordcraft", "gridcraft", "pdfcraft"] as const;
export type PrintableEditorId = (typeof PRINT_EDITORS)[number];

const PRINT_EDITOR_SET: ReadonlySet<string> = new Set(PRINT_EDITORS);

function isPrintableEditor(id: string): id is PrintableEditorId {
  return PRINT_EDITOR_SET.has(id);
}

// Serialized into the sandboxed offline guest. WordCraft/GridCraft assign an application/pdf
// blob URL to a hidden iframe and PdfCraft writes image/png sheet HTML to srcdoc; neither can
// print inside Electron's sandboxed iframe, so hand raw bytes to the host renderer instead.
function installEditorPrint(id: string, origin: string) {
  if (window.parent === window) return;
  const maxPdfBytes = 64 * 1024 * 1024;
  const maxSheetBytes = 256 * 1024 * 1024;
  const maxSheets = 1000;
  const trackedMime = id === "pdfcraft" ? "image/png" : "application/pdf";
  const blobs = new Map<string, Blob>();

  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    const url = create(object);
    if (object instanceof Blob && object.type === trackedMime) blobs.set(url, object);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
    revoke(url);
  };

  const iframeProto = HTMLIFrameElement.prototype;

  if (id === "pdfcraft") {
    const parsePt = (value: string | null | undefined) => {
      const match = /^\s*([0-9]+(?:\.[0-9]+)?)pt\s*$/i.exec(value ?? "");
      const parsed = match ? Number(match[1]) : Number.NaN;
      return Number.isFinite(parsed) && parsed >= 1 && parsed <= 14400 ? parsed : undefined;
    };

    const handleSrcdoc = (frame: HTMLIFrameElement, html: string) => {
      const parsed = new DOMParser().parseFromString(html, "text/html");
      const css = parsed.querySelector("style")?.textContent ?? "";
      const pageMatch =
        /@page\s*\{\s*size\s*:\s*([0-9]+(?:\.[0-9]+)?)pt\s+([0-9]+(?:\.[0-9]+)?)pt/i.exec(css);
      const paperW = pageMatch ? Number(pageMatch[1]) : 612;
      const paperH = pageMatch ? Number(pageMatch[2]) : 792;
      const paperWidthPt = Number.isFinite(paperW) && paperW >= 1 && paperW <= 14400 ? paperW : 612;
      const paperHeightPt =
        Number.isFinite(paperH) && paperH >= 1 && paperH <= 14400 ? paperH : 792;

      const entries: {
        widthPt: number;
        heightPt: number;
        turned: boolean;
        blob: Blob;
        url: string;
      }[] = [];
      let totalBytes = 0;
      for (const div of Array.from(parsed.body.children)) {
        if (div.tagName !== "DIV") continue;
        const img = div.querySelector("img");
        const src = img?.getAttribute("src") ?? "";
        const blob = blobs.get(src);
        if (!blob) return false;
        totalBytes += blob.size;
        if (entries.length >= maxSheets || totalBytes > maxSheetBytes) return true;
        const turned = div.classList.contains("turned");
        const widthPt = turned ? paperHeightPt : (parsePt(img?.style.width) ?? paperWidthPt);
        const heightPt = turned ? paperWidthPt : (parsePt(img?.style.height) ?? paperHeightPt);
        entries.push({ widthPt, heightPt, turned, blob, url: src });
      }
      if (entries.length === 0) return false;
      for (const entry of entries) blobs.delete(entry.url);

      const title = parsed.title || document.title || "PdfCraft";
      void Promise.all(
        entries.map(async (entry) => ({
          widthPt: entry.widthPt,
          heightPt: entry.heightPt,
          turned: entry.turned,
          png: await entry.blob.arrayBuffer(),
        })),
      )
        .then((sheets) => {
          const buffers = sheets.map((sheet) => sheet.png);
          window.parent.postMessage(
            {
              channel: "artcraft:print",
              kind: "sheets",
              title,
              paperWidthPt,
              paperHeightPt,
              sheets,
            },
            origin,
            buffers,
          );
        })
        .catch(() => {})
        .finally(() => {
          frame.onload = null;
          frame.remove();
          for (const entry of entries) revoke(entry.url);
        });
      return true;
    };

    const srcdocDesc = Object.getOwnPropertyDescriptor(iframeProto, "srcdoc");
    if (srcdocDesc?.set) {
      const nativeSet = srcdocDesc.set;
      Object.defineProperty(iframeProto, "srcdoc", {
        configurable: true,
        enumerable: srcdocDesc.enumerable ?? true,
        ...(srcdocDesc.get ? { get: srcdocDesc.get } : {}),
        set(value: string) {
          if (typeof value === "string" && handleSrcdoc(this, value)) return;
          nativeSet.call(this, value);
        },
      });
    }
    const nativeSetAttribute = iframeProto.setAttribute;
    iframeProto.setAttribute = function (name: string, value: string) {
      if (name.toLowerCase() === "srcdoc" && handleSrcdoc(this, String(value))) return;
      nativeSetAttribute.call(this, name, value);
    };
    return;
  }

  const handlePdfSrc = (frame: HTMLIFrameElement, url: string) => {
    const blob = blobs.get(url);
    if (!blob) return false;
    blobs.delete(url);
    if (blob.size > 0 && blob.size <= maxPdfBytes) {
      const title = document.title || id;
      void blob
        .arrayBuffer()
        .then((bytes) => {
          window.parent.postMessage(
            { channel: "artcraft:print", kind: "pdf", title, bytes },
            origin,
            [bytes],
          );
        })
        .catch(() => {})
        .finally(() => {
          frame.onload = null;
          frame.remove();
          revoke(url);
        });
    } else {
      frame.onload = null;
      frame.remove();
      revoke(url);
    }
    return true;
  };

  const srcDesc = Object.getOwnPropertyDescriptor(iframeProto, "src");
  if (srcDesc?.set) {
    const nativeSet = srcDesc.set;
    Object.defineProperty(iframeProto, "src", {
      configurable: true,
      enumerable: srcDesc.enumerable ?? true,
      ...(srcDesc.get ? { get: srcDesc.get } : {}),
      set(value: string) {
        if (typeof value === "string" && handlePdfSrc(this, value)) return;
        nativeSet.call(this, value);
      },
    });
  }
  const nativeSetAttribute = iframeProto.setAttribute;
  iframeProto.setAttribute = function (name: string, value: string) {
    if (name.toLowerCase() === "src" && handlePdfSrc(this, String(value))) return;
    nativeSetAttribute.call(this, name, value);
  };
}

export function editorPrintScript(id: string, origin: string): string {
  if (!isPrintableEditor(id)) return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installEditorPrint.toString()})(${JSON.stringify(id)},${target});</script>`;
}
