export const PRINT_CHANNEL = "artcraft:print";
export const PRINT_DONE_CHANNEL = "artcraft:print:done";
export const PRINT_GESTURE_CHANNEL = "artcraft:print:gesture";

export const PRINT_EDITORS = ["wordcraft", "gridcraft", "pdfcraft"] as const;
export type PrintableEditorId = (typeof PRINT_EDITORS)[number];

const PRINT_EDITOR_SET: ReadonlySet<string> = new Set(PRINT_EDITORS);
const ARTCRAFT_EDITOR_HOST = /^([a-z0-9-]+)\.artcraft\.invalid$/;

export function isPrintableEditor(id: string): id is PrintableEditorId {
  return PRINT_EDITOR_SET.has(id);
}

/** True when a focused frame's origin belongs to one of `PRINT_EDITORS` on the host's scheme. */
export function isPrintableEditorOrigin(
  frameOrigin: string | undefined,
  hostUrl?: string,
): boolean {
  if (!frameOrigin) return false;
  const parsed = URL.parse(frameOrigin);
  if (!parsed) return false;
  const expectedProtocol = hostUrl ? URL.parse(hostUrl)?.protocol : undefined;
  if (expectedProtocol && parsed.protocol !== expectedProtocol) return false;
  const match = ARTCRAFT_EDITOR_HOST.exec(parsed.host);
  return match !== null && isPrintableEditor(match[1]!);
}

// Serialized into the sandboxed offline guest. WordCraft/GridCraft assign an application/pdf
// blob URL to a hidden iframe and PdfCraft writes image/png sheet HTML to srcdoc; neither can
// print inside Electron's sandboxed iframe, so hand raw bytes to the host renderer instead.
function installEditorPrint(id: string, origin: string) {
  if (window.parent === window) return;
  const maxPdfBytes = 64 * 1024 * 1024;
  const maxSheetBytes = 256 * 1024 * 1024;
  const maxSheets = 1000;
  const maxPending = 16;
  const gestureThrottleMs = 250;
  const trackedMime = id === "pdfcraft" ? "image/png" : "application/pdf";
  const blobs = new Map<string, Blob>();
  const disarmed = new WeakSet<HTMLIFrameElement>();
  const pending = new Map<number, () => void>();
  let nextJobId = 0;
  let lastGestureAt = -gestureThrottleMs;

  if (typeof window.addEventListener === "function") {
    const bareModifiers = new Set(["Meta", "Control", "Alt", "Shift"]);
    const reportGesture = (event: Event) => {
      if (event.type === "keydown") {
        const key = (event as KeyboardEvent).key;
        if (typeof key === "string" && bareModifiers.has(key)) return;
      }
      const now =
        typeof window.performance?.now === "function"
          ? window.performance.now()
          : lastGestureAt + gestureThrottleMs;
      if (now - lastGestureAt < gestureThrottleMs) return;
      lastGestureAt = now;
      try {
        window.parent.postMessage({ channel: "artcraft:print:gesture" }, origin);
      } catch {
        // Ignore if parent frame is unavailable.
      }
    };
    window.addEventListener("pointerdown", reportGesture, { capture: true, passive: true });
    window.addEventListener("keydown", reportGesture, { capture: true, passive: true });
    window.addEventListener("message", (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== origin) return;
      const data = event.data as { channel?: unknown; jobId?: unknown } | null;
      if (!data || typeof data !== "object") return;
      if (data.channel !== "artcraft:print:done" || typeof data.jobId !== "number") return;
      pending.get(data.jobId)?.();
    });
    window.addEventListener("pagehide", () => {
      for (const finish of Array.from(pending.values())) finish();
    });
  }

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
  const nativeAddEventListener = iframeProto.addEventListener;
  if (typeof nativeAddEventListener === "function") {
    iframeProto.addEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "load" && disarmed.has(this)) return;
      if (!listener) return;
      nativeAddEventListener.call(this, type, listener, options);
    };
  }

  const beginJob = (frame: HTMLIFrameElement, urls: readonly string[]) => {
    const jobId = ++nextJobId;
    disarmed.add(frame);
    frame.onload = null;
    let urlsRevoked = false;
    let finished = false;
    const revokeUrls = () => {
      if (urlsRevoked) return;
      urlsRevoked = true;
      for (const u of urls) revoke(u);
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      pending.delete(jobId);
      frame.onload = null;
      frame.remove();
      revokeUrls();
      try {
        if (typeof window.dispatchEvent === "function" && typeof Event === "function") {
          window.dispatchEvent(new Event("afterprint"));
        }
      } catch {
        // Ignore if host environment disallows synthetic window events.
      }
    };
    if (pending.size >= maxPending) {
      const oldest = pending.values().next().value;
      oldest?.();
    }
    pending.set(jobId, finish);
    // PdfCraft appends the frame after setting srcdoc; detach it on the next microtask.
    void Promise.resolve().then(() => {
      frame.onload = null;
      frame.remove();
    });
    return { jobId, finish, revokeUrls };
  };

  const postError = (jobId: number, reason: string, finish: () => void) => {
    try {
      window.parent.postMessage(
        { channel: "artcraft:print", kind: "error", jobId, reason },
        origin,
      );
    } catch {
      finish();
    }
  };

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
      }[] = [];
      const allUrls: string[] = [];
      let totalBytes = 0;
      let rejectReason: string | undefined;
      for (const div of Array.from(parsed.body.children)) {
        if (div.tagName !== "DIV") continue;
        const img = div.querySelector("img");
        const src = img?.getAttribute("src") ?? "";
        const blob = blobs.get(src);
        if (!blob) return false;
        allUrls.push(src);
        if (rejectReason) continue;
        if (blob.size === 0) {
          rejectReason = "empty";
          continue;
        }
        totalBytes += blob.size;
        if (entries.length >= maxSheets) {
          rejectReason = "too-many-pages";
          continue;
        }
        if (totalBytes > maxSheetBytes) {
          rejectReason = "too-large";
          continue;
        }
        const turned = div.classList.contains("turned");
        const widthPt = turned ? paperHeightPt : (parsePt(img?.style.width) ?? paperWidthPt);
        const heightPt = turned ? paperWidthPt : (parsePt(img?.style.height) ?? paperHeightPt);
        entries.push({ widthPt, heightPt, turned, blob });
      }
      if (allUrls.length === 0) return false;
      for (const u of allUrls) blobs.delete(u);

      const job = beginJob(frame, allUrls);
      if (rejectReason) {
        job.revokeUrls();
        postError(job.jobId, rejectReason, job.finish);
        return true;
      }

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
          job.revokeUrls();
          const buffers = sheets.map((sheet) => sheet.png);
          window.parent.postMessage(
            {
              channel: "artcraft:print",
              kind: "sheets",
              jobId: job.jobId,
              title,
              paperWidthPt,
              paperHeightPt,
              sheets,
            },
            origin,
            buffers,
          );
        })
        .catch(() => {
          job.revokeUrls();
          postError(job.jobId, "read-failed", job.finish);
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
    const job = beginJob(frame, [url]);
    if (blob.size === 0) {
      job.revokeUrls();
      postError(job.jobId, "empty", job.finish);
      return true;
    }
    if (blob.size > maxPdfBytes) {
      job.revokeUrls();
      postError(job.jobId, "too-large", job.finish);
      return true;
    }
    const title = document.title || id;
    void blob
      .arrayBuffer()
      .then((bytes) => {
        job.revokeUrls();
        window.parent.postMessage(
          { channel: "artcraft:print", kind: "pdf", jobId: job.jobId, title, bytes },
          origin,
          [bytes],
        );
      })
      .catch(() => {
        job.revokeUrls();
        postError(job.jobId, "read-failed", job.finish);
      });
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
