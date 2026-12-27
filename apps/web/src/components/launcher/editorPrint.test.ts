import { expect, it, vi } from "vite-plus/test";
import {
  buildPrintDocumentHtml,
  connectEditorPrint,
  createPrintCoordinator,
  isPrintableEditor,
  parsePrintMessage,
  planPdfPrintDpi,
  printSheetsInHost,
  readPngDimensions,
  renderPdfToPrintSheets,
  startDesktopPrintInputMonitor,
  type IsolatedPdfHandle,
  type PrintableSheet,
  type PrintFailureReason,
  type PrintNotifier,
} from "./editorPrint";

const pdfHeader = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]).buffer;

function makePngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(33);
  const bytes = new Uint8Array(buf);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf);
  view.setUint32(8, 13, false); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 6; // color type RGBA
  return bytes;
}

const letterPng = makePngHeader(2550, 3300);

function createTestNotifier() {
  const failures: Array<{ reason: PrintFailureReason; title: string; description: string }> = [];
  const progressUpdates: string[] = [];
  const confirms: Array<{ title: string; description: string }> = [];
  let cancelCallback: (() => void) | undefined;
  let dialogOpenCancelCallback: (() => void) | undefined;
  let confirmPrintCallback: (() => boolean) | undefined;
  let confirmDismissCallback: (() => void) | undefined;
  let progressOpened = 0;
  let progressClosed = 0;
  let dialogOpenShown = 0;
  let confirmOpened = 0;
  let confirmUpdated = 0;
  let confirmClosed = 0;

  const notifier: PrintNotifier = {
    showFailure: (reason, notice) => {
      failures.push({ reason, title: notice.title, description: notice.description });
    },
    startProgress: (onCancel) => {
      progressOpened++;
      cancelCallback = onCancel;
      return {
        update: (description) => {
          progressUpdates.push(description);
        },
        close: () => {
          progressClosed++;
        },
      };
    },
    showDialogOpen: (onCancel) => {
      dialogOpenShown++;
      dialogOpenCancelCallback = onCancel;
      return { close: () => {} };
    },
    offerPrintConfirm: (title, description, onPrint, onDismiss) => {
      confirmOpened++;
      confirms.push({ title, description });
      confirmPrintCallback = onPrint;
      confirmDismissCallback = onDismiss;
      return {
        update: (nextTitle, nextDescription, nextOnPrint, nextOnDismiss) => {
          confirmUpdated++;
          confirms.push({ title: nextTitle, description: nextDescription });
          confirmPrintCallback = nextOnPrint;
          confirmDismissCallback = nextOnDismiss;
        },
        close: () => {
          confirmClosed++;
        },
      };
    },
  };

  return {
    notifier,
    failures,
    progressUpdates,
    confirms,
    triggerCancel: () => cancelCallback?.(),
    triggerDialogOpenCancel: () => dialogOpenCancelCallback?.(),
    triggerConfirmPrint: () => confirmPrintCallback?.() ?? false,
    triggerConfirmDismiss: () => confirmDismissCallback?.(),
    counts: () => ({
      progressOpened,
      progressClosed,
      dialogOpenShown,
      confirmOpened,
      confirmUpdated,
      confirmClosed,
    }),
  };
}

async function flushMicrotasks() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

it("leaves host print input tracking off at startup", () => {
  const host = new EventTarget() as Window;
  using listen = vi.spyOn(host, "addEventListener");
  const stop = startDesktopPrintInputMonitor(host);
  expect(listen).not.toHaveBeenCalled();
  stop();
});

it("recognizes only WordCraft, GridCraft, and PdfCraft print messages", () => {
  expect(["wordcraft", "gridcraft", "pdfcraft"].map(isPrintableEditor)).toEqual([true, true, true]);
  expect(
    ["deckcraft", "figcraft", "photocraft", "excalidraw", "opendesign"].map(isPrintableEditor),
  ).toEqual([false, false, false, false, false]);
});

it("reads PNG IHDR dimensions and rejects decompression bombs before decoding", () => {
  expect(readPngDimensions(makePngHeader(2550, 3300))).toEqual({ width: 2550, height: 3300 });
  expect(readPngDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeUndefined();
  expect(readPngDimensions(makePngHeader(0, 100))).toBeUndefined();

  // Single 60,000 x 60,000 PNG bomb is rejected before any decoding.
  const bombPng = makePngHeader(60_000, 60_000);
  expect(
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      jobId: 7,
      title: "Bomb",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: bombPng.buffer }],
    }),
  ).toEqual({ ok: false, reason: "image-too-large", jobId: 7 });

  const oversizePage = makePngHeader(8_001, 8_000);
  expect(
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Big",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: oversizePage.buffer }],
    }),
  ).toEqual({ ok: false, reason: "image-too-large", jobId: undefined });
});

it("accepts A2 and long PdfCraft jobs within the sheet, page and byte limits", () => {
  const parse = (count: number, png: Uint8Array) =>
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Many",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: Array.from({ length: count }, () => ({
        widthPt: 612,
        heightPt: 792,
        turned: false,
        png: png.buffer,
      })),
    });
  expect(parse(1, makePngHeader(4961, 7016))?.ok).toBe(true);
  expect(parse(1, makePngHeader(8000, 8000))?.ok).toBe(true);
  for (const count of [61, 100]) expect(parse(count, makePngHeader(2550, 3300))?.ok).toBe(true);
  const page = makePngHeader(1700, 2200);
  for (const count of [137, 300, 1000]) expect(parse(count, page)?.ok).toBe(true);
  expect(parse(1001, page)).toMatchObject({ ok: false, reason: "too-many-pages" });
  const megabyte = new Uint8Array(1024 * 1024);
  megabyte.set(page);
  expect(parse(256, megabyte)?.ok).toBe(true);
  expect(parse(257, megabyte)).toMatchObject({ ok: false, reason: "too-large" });
});

it("validates print payloads strictly by editor, magic bytes, and bounds", () => {
  expect(
    parsePrintMessage("wordcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 1,
      title: "Report\u0007\u202Eevil\u200E",
      bytes: pdfHeader,
    }),
  ).toMatchObject({ ok: true, jobId: 1, request: { kind: "pdf", title: "Report evil" } });
  expect(
    parsePrintMessage("gridcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "Budget",
      bytes: pdfHeader,
    }),
  ).toMatchObject({ ok: true, request: { kind: "pdf", title: "Budget" } });

  // Non-print messages return undefined (ignored).
  expect(parsePrintMessage("wordcraft", { channel: "other" })).toBeUndefined();
  expect(
    parsePrintMessage("deckcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: pdfHeader,
    }),
  ).toBeUndefined();

  // Cross-editor misuse, empty files, and bad magic bytes return structured failure reasons.
  expect(
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: pdfHeader,
    }),
  ).toEqual({ ok: false, reason: "damaged", jobId: undefined });
  expect(
    parsePrintMessage("wordcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: new ArrayBuffer(0),
    }),
  ).toEqual({ ok: false, reason: "empty", jobId: undefined });
  expect(
    parsePrintMessage("wordcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]).buffer,
    }),
  ).toEqual({ ok: false, reason: "damaged", jobId: undefined });
  expect(
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Doc",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng.buffer }],
    }),
  ).toMatchObject({
    ok: true,
    request: { kind: "sheets", title: "Doc", paper: { widthPt: 612, heightPt: 792 } },
  });
  expect(
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Doc",
      paperWidthPt: Number.NaN,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng.buffer }],
    }),
  ).toEqual({ ok: false, reason: "damaged", jobId: undefined });
  expect(
    parsePrintMessage("wordcraft", {
      channel: "artcraft:print",
      kind: "error",
      jobId: 4,
      reason: "too-large",
    }),
  ).toEqual({ ok: false, reason: "too-large", jobId: 4 });
});

it("keeps every page's own size and orientation for mixed portrait, landscape, and A4 sheets", () => {
  const html = buildPrintDocumentHtml(
    'Q4 <script>alert(1)</script> "Report"',
    { widthPt: 612, heightPt: 792 },
    [
      { widthPt: 612, heightPt: 792, turned: false, url: "blob:t3code://app/1" },
      { widthPt: 792, heightPt: 612, turned: false, url: "blob:t3code://app/2" },
      { widthPt: 595.28, heightPt: 841.89, turned: false, url: "blob:t3code://app/3" },
    ],
  );
  expect(html).toContain(
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob:; style-src 'unsafe-inline'">`,
  );
  expect(html).not.toContain("<script>");
  expect(html).toContain(
    "<title>Q4 &lt;script&gt;alert(1)&lt;/script&gt; &quot;Report&quot;</title>",
  );
  expect(html).toContain("@page{size:612pt 792pt;margin:0}");
  // Landscape Letter gets its own landscape @page rule instead of rotating sideways onto portrait.
  expect(html).toContain("@page s0{size:792pt 612pt;margin:0}");
  expect(html).toContain(
    '<div class="s0"><img alt="" style="width:792pt;height:612pt" src="blob:t3code://app/2"></div>',
  );
  expect(html).not.toContain('class="turned"');
  // A4 gets its own @page rule.
  expect(html).toContain("@page s1{size:595.28pt 841.89pt;margin:0}");
  expect(html).toContain(
    '<div class="s1"><img alt="" style="width:595.28pt;height:841.89pt" src="blob:t3code://app/3"></div>',
  );

  // Explicit PdfCraft turned sheets still preserve rotation.
  const explicitTurned = buildPrintDocumentHtml("PdfCraft", { widthPt: 612, heightPt: 792 }, [
    { widthPt: 792, heightPt: 612, turned: true, url: "blob:t3code://app/turned" },
  ]);
  expect(explicitTurned).toContain(
    '<div class="turned"><img alt="" src="blob:t3code://app/turned"></div>',
  );

  // Non-blob URLs are rejected.
  expect(() =>
    buildPrintDocumentHtml("Bad", { widthPt: 612, heightPt: 792 }, [
      { widthPt: 612, heightPt: 792, turned: false, url: "https://evil.example/a.png" },
    ]),
  ).toThrow();
});

it("enforces the 8M per-page pixel limit over 72 DPI for huge pages and caps whole-job pixels", () => {
  const [letterDpi, giantDpi] = planPdfPrintDpi([
    { widthPt: 612, heightPt: 792 },
    { widthPt: 4000, heightPt: 4000 },
  ]);
  expect(letterDpi!).toBeGreaterThan(280);
  expect(letterDpi!).toBeLessThanOrEqual(300);

  // 4000 x 4000 pt at 72 DPI would be 16M pixels; pixel cap must win (~50.91 DPI <= 8M pixels).
  expect(giantDpi!).toBeLessThan(52);
  const giantWidthPx = Math.floor((4000 * giantDpi!) / 72);
  const giantHeightPx = Math.floor((4000 * giantDpi!) / 72);
  expect(giantWidthPx * giantHeightPx).toBeLessThanOrEqual(8_000_000);

  // 500 Letter pages scale down so whole-job pixels stay within 512M.
  const manyPages = Array.from({ length: 500 }, () => ({ widthPt: 612, heightPt: 792 }));
  const manyDpis = planPdfPrintDpi(manyPages);
  const totalPixels = manyDpis.reduce(
    (sum, dpi) => sum + Math.floor((612 * dpi) / 72) * Math.floor((792 * dpi) / 72),
    0,
  );
  expect(totalPixels).toBeLessThanOrEqual(512_000_000);
});

it("uses an isolated PDF worker, cancels and destroys it on per-page timeout", async () => {
  vi.useFakeTimers();
  try {
    const destroy = vi.fn();
    const cancelRender = vi.fn();
    const pageCleanup = vi.fn();
    const neverSettles = new Promise<void>(() => {});
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: "", fillRect: vi.fn() }),
    } as unknown as HTMLCanvasElement;

    const openIsolatedPdf = (): IsolatedPdfHandle => ({
      task: {
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale }),
            render: () => ({ promise: neverSettles, cancel: cancelRender }),
            cleanup: pageCleanup,
          }),
        }),
      },
      destroy,
    });

    const promise = renderPdfToPrintSheets(pdfHeader, {
      openIsolatedPdf,
      createCanvas: () => fakeCanvas,
      pageTimeoutMs: 500,
    });
    const rejection = expect(promise).rejects.toMatchObject({ reason: "timeout" });
    await vi.advanceTimersByTimeAsync(500);
    await rejection;

    expect(cancelRender).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalled();
    expect(pageCleanup).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("does not replace a running print when print() returns early and keeps pages alive until afterprint", async () => {
  const coordinator = createPrintCoordinator();
  const events: string[] = [];
  const attributes = new Map<string, string>();
  let createdCount = 0;
  const revoked: string[] = [];
  using _create = vi
    .spyOn(URL, "createObjectURL")
    .mockImplementation(() => `blob:t3code://app/sheet-${++createdCount}`);
  using _revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });

  const makeFakeDoc = () => {
    const contentWindow = Object.assign(new EventTarget(), {
      focus: () => events.push("focus"),
      print: () => {
        events.push("print");
        contentWindow.dispatchEvent(new Event("beforeprint"));
      },
    }) as unknown as Window;
    const fakeImg = {
      decode: async () => {
        events.push("decode");
      },
    };
    const fakeFrame = Object.assign(new EventTarget(), {
      srcdoc: "",
      tabIndex: 0,
      contentWindow,
      contentDocument: { images: [fakeImg] },
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      remove: () => events.push("remove"),
    });
    const fakeDoc = {
      body: {
        appendChild: () => {
          queueMicrotask(() => fakeFrame.dispatchEvent(new Event("load")));
        },
      },
      createElement: () => fakeFrame,
    } as unknown as Document;
    return { fakeDoc, contentWindow };
  };

  const first = makeFakeDoc();
  const firstPromise = printSheetsInHost(
    first.fakeDoc,
    "Quarterly <Report>",
    { widthPt: 612, heightPt: 792 },
    [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    { coordinator },
  );
  await flushMicrotasks();

  // print() fired beforeprint without afterprint yet: frame stays live and a second print is refused.
  expect(attributes.get("sandbox")).toBe("allow-same-origin allow-modals");
  expect(events).toEqual(["decode", "focus", "print"]);
  expect(revoked).toEqual([]);

  const second = makeFakeDoc();
  await expect(
    printSheetsInHost(
      second.fakeDoc,
      "Second",
      { widthPt: 612, heightPt: 792 },
      [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
      { coordinator },
    ),
  ).rejects.toMatchObject({ reason: "busy" });

  // Once afterprint arrives, cleanup removes the frame and releases printing.
  first.contentWindow.dispatchEvent(new Event("afterprint"));
  await firstPromise;
  expect(events).toEqual(["decode", "focus", "print", "remove"]);
  expect(revoked).toEqual(["blob:t3code://app/sheet-1"]);
  expect(coordinator.activePrint).toBeUndefined();
});

it("shows plain notices on errors, blocks unprompted print loops, and enforces burst limits", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestMessages: unknown[] = [];
  const guest = {
    postMessage: (msg: unknown) => guestMessages.push(msg),
    focus: vi.fn(),
  } as unknown as Window;
  const frame = { contentWindow: guest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = false;
  const coordinator = createPrintCoordinator();
  const { notifier, failures, counts } = createTestNotifier();
  const fakeSheet: PrintableSheet = {
    widthPt: 612,
    heightPt: 792,
    turned: false,
    png: letterPng,
  };
  const renderPdf = vi.fn(async () => ({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [fakeSheet],
  }));
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
    burstWindowMs: 30_000,
    maxPrintsPerWindow: 2,
  });

  const send = (data: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel: "artcraft:print", ...data },
        ...overrides,
      }),
    );

  // Wrong origin/source are ignored completely.
  send(
    { kind: "pdf", jobId: 1, title: "Doc", bytes: pdfHeader },
    { origin: "https://evil.example" },
  );
  expect(failures).toEqual([]);

  // Empty and damaged PDFs produce clear notices and reply done to the guest.
  send({ kind: "pdf", jobId: 2, title: "Empty", bytes: new ArrayBuffer(0) });
  send({ kind: "pdf", jobId: 3, title: "Bad", bytes: new Uint8Array([1, 2, 3]).buffer });
  expect(failures.map((f) => f.reason)).toEqual(["empty", "damaged"]);
  expect(guestMessages).toEqual([
    { channel: "artcraft:print:done", jobId: 2 },
    { channel: "artcraft:print:done", jobId: 3 },
  ]);

  // Unprompted prints without activation never open a print window; they show at most one confirm notice.
  send({ kind: "pdf", jobId: 4, title: "Loop1", bytes: pdfHeader });
  send({ kind: "pdf", jobId: 5, title: "Loop2", bytes: pdfHeader });
  expect(printSheets).not.toHaveBeenCalled();
  expect(counts().confirmOpened).toBe(1);
  expect(counts().confirmUpdated).toBe(1);
  expect(failures.map((f) => f.reason)).toEqual(["empty", "damaged"]);

  // With fresh user activation per click, print #1 and print #2 succeed; print #3 inside burst window is blocked.
  nowMs += 11_000;
  userActivated = true;
  send({ kind: "pdf", jobId: 6, title: "Doc1", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  nowMs += 6_000;
  send({ kind: "pdf", jobId: 8, title: "Doc2", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);

  nowMs += 6_000;
  send({ kind: "pdf", jobId: 9, title: "Doc3", bytes: pdfHeader });
  expect(printSheets).toHaveBeenCalledTimes(2);
  expect(failures.at(-1)?.reason).toBe("rate-limited");

  handle.disconnect();
});

it("shows progress with Cancel, frees printing when an app closes, and handles switching tabs", async () => {
  vi.useFakeTimers();
  try {
    const doc = { activeElement: null as unknown };
    const host = Object.assign(new EventTarget(), {
      document: doc as unknown as Document,
    }) as unknown as Window;
    const wcGuestMessages: unknown[] = [];
    const wcGuest = {
      postMessage: (m: unknown) => wcGuestMessages.push(m),
      focus: vi.fn(),
    } as unknown as Window;
    const gcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
    const wcFrame = { contentWindow: wcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
    const gcFrame = { contentWindow: gcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
    const wcOrigin = "t3code://wordcraft.artcraft.invalid";
    const gcOrigin = "t3code://gridcraft.artcraft.invalid";

    const coordinator = createPrintCoordinator();
    const wcUi = createTestNotifier();
    const gcUi = createTestNotifier();
    let wcVisible = true;
    let gcVisible = true;
    let nowMs = 1_000;

    const fakeSheet: PrintableSheet = {
      widthPt: 612,
      heightPt: 792,
      turned: false,
      png: letterPng,
    };

    let deferred = Promise.withResolvers<{
      paper: { widthPt: number; heightPt: number };
      sheets: readonly PrintableSheet[];
    }>();
    const wcRender = vi.fn(
      async (
        _bytes: ArrayBuffer,
        opts?: { onProgress?: (p: number, t: number) => void; signal?: AbortSignal },
      ) => {
        opts?.onProgress?.(1, 4);
        opts?.onProgress?.(2, 4);
        return await new Promise<{
          paper: { widthPt: number; heightPt: number };
          sheets: readonly PrintableSheet[];
        }>((resolve, reject) => {
          opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
          void deferred.promise.then(resolve, reject);
        });
      },
    );
    const wcPrint = vi.fn(async () => {});
    const gcRender = vi.fn(async () => ({
      paper: { widthPt: 612, heightPt: 792 },
      sheets: [fakeSheet],
    }));
    const gcPrint = vi.fn(async () => {});

    const wcHandle = connectEditorPrint(host, wcFrame, "wordcraft", wcOrigin, () => wcVisible, {
      renderPdf: wcRender,
      printSheets: wcPrint,
      coordinator,
      notifier: wcUi.notifier,
      now: () => nowMs,
      hasUserActivation: () => true,
      pendingReturnTimeoutMs: 5_000,
    });
    const gcHandle = connectEditorPrint(host, gcFrame, "gridcraft", gcOrigin, () => gcVisible, {
      renderPdf: gcRender,
      printSheets: gcPrint,
      coordinator,
      notifier: gcUi.notifier,
      now: () => nowMs,
      hasUserActivation: () => true,
    });

    const sendFrom = (source: Window, origin: string, jobId: number) =>
      host.dispatchEvent(
        Object.assign(new Event("message"), {
          source,
          origin,
          data: {
            channel: "artcraft:print",
            kind: "pdf",
            jobId,
            title: "Long Doc",
            bytes: pdfHeader,
          },
        }),
      );

    // 1. WordCraft starts preparing; progress updates show and GridCraft sees busy notice.
    doc.activeElement = wcFrame;
    sendFrom(wcGuest, wcOrigin, 1);
    await flushMicrotasks();
    expect(wcUi.progressUpdates).toHaveLength(2);

    doc.activeElement = gcFrame;
    sendFrom(gcGuest, gcOrigin, 10);
    expect(gcUi.failures.map((f) => f.reason)).toEqual(["busy"]);

    // 2. User clicks Cancel on WordCraft's progress toast -> aborts job and returns focus to the app.
    doc.activeElement = { isConnected: false } as unknown as Element;
    wcUi.triggerCancel();
    await flushMicrotasks();
    expect(wcPrint).not.toHaveBeenCalled();
    expect(wcUi.failures).toEqual([]);
    expect(wcGuestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 1 });
    expect(wcFrame.focus).toHaveBeenCalledTimes(1);

    // 3. Switch tabs while preparing: hold silently while hidden and show one-click Print notice on return.
    nowMs += 6_000;
    doc.activeElement = wcFrame;
    deferred = Promise.withResolvers();
    sendFrom(wcGuest, wcOrigin, 2);
    await flushMicrotasks();
    wcVisible = false;
    deferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
    await flushMicrotasks();

    expect(wcPrint).not.toHaveBeenCalled();
    expect(wcUi.counts().confirmOpened).toBe(0);
    expect(coordinator.activeController).toBeUndefined();

    // Returning to WordCraft shows the confirm notice naming the app & document; clicking Print after 500ms opens the dialog.
    wcVisible = true;
    wcHandle.onVisible();
    await flushMicrotasks();
    expect(wcUi.counts().confirmOpened).toBe(1);
    expect(wcUi.confirms.at(-1)?.title).toContain("Long Doc");
    expect(wcUi.confirms.at(-1)?.title).toContain("WordCraft");
    // Click inside 500ms guard is ignored; click after 500ms proceeds.
    expect(wcUi.triggerConfirmPrint()).toBe(false);
    nowMs += 600;
    expect(wcUi.triggerConfirmPrint()).toBe(true);
    await flushMicrotasks();
    expect(wcPrint).toHaveBeenCalledTimes(1);
    expect(wcGuestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 2 });

    // 3b. If the user does not return before the waiting job expires, discard cleanly and notify guest.
    nowMs += 6_000;
    doc.activeElement = wcFrame;
    deferred = Promise.withResolvers();
    sendFrom(wcGuest, wcOrigin, 22);
    await flushMicrotasks();
    wcVisible = false;
    deferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wcGuestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 22 });

    // 4. Closing WordCraft while a job is preparing immediately frees printing for GridCraft.
    wcVisible = true;
    nowMs += 35_000;
    doc.activeElement = wcFrame;
    deferred = Promise.withResolvers();
    sendFrom(wcGuest, wcOrigin, 3);
    await flushMicrotasks();
    wcHandle.disconnect();
    await flushMicrotasks();

    nowMs += 6_000;
    doc.activeElement = gcFrame;
    sendFrom(gcGuest, gcOrigin, 11);
    await flushMicrotasks();
    expect(gcPrint).toHaveBeenCalledTimes(1);

    gcHandle.disconnect();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a captured print gesture across slow >5s exports and shows no notices if hidden during the delay", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestMessages: unknown[] = [];
  const guest = {
    postMessage: (msg: unknown) => guestMessages.push(msg),
    focus: vi.fn(),
  } as unknown as Window;
  const frame = { contentWindow: guest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://pdfcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = false;
  let visible = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "pdfcraft", origin, () => visible, {
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const sendMessage = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data,
      }),
    );

  // Forged gesture without real user activation never prints directly; asks via confirm notice.
  sendMessage({ channel: "artcraft:print:gesture" });
  sendMessage({
    channel: "artcraft:print",
    kind: "sheets",
    jobId: 1,
    title: "Forged",
    paperWidthPt: 612,
    paperHeightPt: 792,
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng.buffer }],
  });
  expect(printSheets).not.toHaveBeenCalled();
  expect(ui.counts().confirmOpened).toBe(1);

  // Real click/Cmd+P at t=0 followed by a 5.6s export after transient activation expires prints directly.
  userActivated = true;
  sendMessage({ channel: "artcraft:print:gesture" });
  nowMs += 5_600;
  userActivated = false;
  sendMessage({
    channel: "artcraft:print",
    kind: "sheets",
    jobId: 2,
    title: "Slow Doc",
    paperWidthPt: 612,
    paperHeightPt: 792,
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng.buffer }],
  });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  // Switching away during a real slow export shows no notice while hidden, then offers Print on return.
  nowMs += 1_000;
  userActivated = true;
  sendMessage({ channel: "artcraft:print:gesture" });
  visible = false;
  handle.onHidden();
  nowMs += 5_600;
  userActivated = false;
  sendMessage({
    channel: "artcraft:print",
    kind: "sheets",
    jobId: 3,
    title: "Slow Hidden",
    paperWidthPt: 612,
    paperHeightPt: 792,
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng.buffer }],
  });
  await flushMicrotasks();
  expect(ui.failures).toEqual([]);
  expect(ui.counts().confirmOpened).toBe(1);

  visible = true;
  handle.onVisible();
  expect(ui.counts().confirmOpened).toBe(2);
  expect(ui.confirms.at(-1)?.title).toContain("Slow Hidden");
  expect(ui.confirms.at(-1)?.title).toContain("PdfCraft");
  nowMs += 600;
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);
  expect(guestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 3 });

  handle.disconnect();
});

it("rebinds Cancel to the resumed job after switching away and returning to a ready print", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestMessages: unknown[] = [];
  const guest = {
    postMessage: (msg: unknown) => guestMessages.push(msg),
    focus: vi.fn(),
  } as unknown as Window;
  const frame = { contentWindow: guest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://wordcraft.artcraft.invalid";

  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  let visible = true;
  const fakeSheet: PrintableSheet = {
    widthPt: 612,
    heightPt: 792,
    turned: false,
    png: letterPng,
  };
  const renderDeferred = Promise.withResolvers<{
    paper: { widthPt: number; heightPt: number };
    sheets: readonly PrintableSheet[];
  }>();
  const printDeferred = Promise.withResolvers<void>();
  let resumedSignal: AbortSignal | undefined;
  let dialogOpened = false;

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => visible, {
    renderPdf: async () => renderDeferred.promise,
    printSheets: async (_doc, _title, _paper, _sheets, opts) => {
      resumedSignal = opts?.signal;
      await new Promise<void>((resolve, reject) => {
        opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        void printDeferred.promise.then(() => {
          if (!opts?.signal?.aborted) dialogOpened = true;
          resolve();
        });
      });
    },
    coordinator,
    notifier: ui.notifier,
    hasUserActivation: () => true,
    confirmClickGuardMs: 0,
  });

  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: guest,
      origin,
      data: { channel: "artcraft:print", kind: "pdf", jobId: 1, title: "Doc", bytes: pdfHeader },
    }),
  );
  await flushMicrotasks();
  visible = false;
  renderDeferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
  await flushMicrotasks();
  expect(ui.counts().confirmOpened).toBe(0);

  // Return to tab -> click Print on confirm notice -> press Cancel while the print frame is still loading.
  visible = true;
  handle.onVisible();
  expect(ui.counts().confirmOpened).toBe(1);
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(resumedSignal).toBeDefined();
  expect(resumedSignal?.aborted).toBe(false);

  ui.triggerCancel();
  await flushMicrotasks();
  expect(resumedSignal?.aborted).toBe(true);
  expect(coordinator.activeController).toBeUndefined();
  expect(dialogOpened).toBe(false);
  expect(ui.failures).toEqual([]);
  expect(guestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 1 });

  handle.disconnect();
});

it("does not open the print window if the tab becomes hidden while the host frame loads", async () => {
  const coordinator = createPrintCoordinator();
  const events: string[] = [];
  const revoked: string[] = [];
  let visible = true;
  const decodeDeferred = Promise.withResolvers<void>();

  using _create = vi
    .spyOn(URL, "createObjectURL")
    .mockImplementation(() => "blob:t3code://app/sheet-bg");
  using _revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });

  const contentWindow = Object.assign(new EventTarget(), {
    focus: () => events.push("focus"),
    print: () => events.push("print"),
  }) as unknown as Window;
  const fakeImg = {
    decode: async () => {
      events.push("decode-start");
      await decodeDeferred.promise;
    },
  };
  const fakeFrame = Object.assign(new EventTarget(), {
    srcdoc: "",
    tabIndex: 0,
    contentWindow,
    contentDocument: { images: [fakeImg] },
    setAttribute: () => {},
    remove: () => events.push("remove"),
  });
  const fakeDoc = {
    body: {
      appendChild: () => {
        queueMicrotask(() => fakeFrame.dispatchEvent(new Event("load")));
      },
    },
    createElement: () => fakeFrame,
  } as unknown as Document;

  const promise = printSheetsInHost(
    fakeDoc,
    "Hidden Print",
    { widthPt: 612, heightPt: 792 },
    [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    { coordinator, isVisible: () => visible },
  );
  const rejection = expect(promise).rejects.toMatchObject({ reason: "tab-switched" });
  await flushMicrotasks();
  visible = false;
  decodeDeferred.resolve();
  await rejection;

  expect(events).toEqual(["decode-start", "remove"]);
  expect(revoked).toEqual(["blob:t3code://app/sheet-bg"]);
  expect(coordinator.activePrint).toBeUndefined();
});

it("allows immediate deliberate reprints across apps once the previous print has finished", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const wcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const gcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const wcFrame = { contentWindow: wcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const gcFrame = { contentWindow: gcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const wcOrigin = "t3code://wordcraft.artcraft.invalid";
  const gcOrigin = "t3code://gridcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = true;
  const coordinator = createPrintCoordinator();
  const wcUi = createTestNotifier();
  const gcUi = createTestNotifier();
  const fakeSheet: PrintableSheet = {
    widthPt: 612,
    heightPt: 792,
    turned: false,
    png: letterPng,
  };
  const renderPdf = vi.fn(async () => ({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [fakeSheet],
  }));
  const printSheets = vi.fn(async () => {});

  const wcHandle = connectEditorPrint(host, wcFrame, "wordcraft", wcOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: wcUi.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });
  const gcHandle = connectEditorPrint(host, gcFrame, "gridcraft", gcOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: gcUi.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const send = (source: Window, origin: string, jobId: number) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source,
        origin,
        data: { channel: "artcraft:print", kind: "pdf", jobId, title: "Doc", bytes: pdfHeader },
      }),
    );

  doc.activeElement = wcFrame;
  send(wcGuest, wcOrigin, 1);
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  // Immediately reprint in another app (50ms later) after a fresh click (activation reset) succeeds without 1.5s cooldown.
  userActivated = false;
  nowMs += 50;
  doc.activeElement = gcFrame;
  send(gcGuest, gcOrigin, 98);
  userActivated = true;
  send(gcGuest, gcOrigin, 2);
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);

  // After a fresh activation in WordCraft, reprint succeeds immediately without any 1.5s cooldown.
  userActivated = false;
  nowMs += 50;
  doc.activeElement = wcFrame;
  send(wcGuest, wcOrigin, 99);
  userActivated = true;
  send(wcGuest, wcOrigin, 3);
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(3);
  expect(gcUi.failures).toEqual([]);

  wcHandle.disconnect();
  gcHandle.disconnect();
});

it("keeps rendered canvas pixels within 8M even when a PDF page exceeds MAX_SHEET_PT", async () => {
  let renderedWidth = 0;
  let renderedHeight = 0;
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillStyle: "", fillRect: vi.fn() }),
  } as unknown as HTMLCanvasElement;

  const openIsolatedPdf = (): IsolatedPdfHandle => ({
    task: {
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: ({ scale }) => ({ width: 28_800 * scale, height: 14_400 * scale }),
          render: ({ canvas }) => {
            renderedWidth = canvas.width;
            renderedHeight = canvas.height;
            return { promise: Promise.resolve(), cancel: vi.fn() };
          },
          cleanup: vi.fn(),
        }),
      }),
    },
    destroy: vi.fn(),
  });

  const result = await renderPdfToPrintSheets(pdfHeader, {
    openIsolatedPdf,
    createCanvas: () => fakeCanvas,
    encodeCanvas: async () => letterPng,
  });

  expect(renderedWidth * renderedHeight).toBeGreaterThan(0);
  expect(renderedWidth * renderedHeight).toBeLessThanOrEqual(8_000_000);
  expect(result.paper).toEqual({ widthPt: 14_400, heightPt: 7_200 });
});

it("ignores clicks on tabs or typing in chat when focus is not in the editor frame", async () => {
  const otherElement = {} as Element;
  const host = Object.assign(new EventTarget(), {
    document: { activeElement: otherElement } as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = { contentWindow: guest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 1_000;
  let userActivated = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf: async () => ({
      paper: { widthPt: 612, heightPt: 792 },
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    }),
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const send = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data,
      }),
    );

  // Click on tab bar (trusted host input), then guest sends print 55s later -> no print window.
  host.dispatchEvent(trustedEvent("pointerdown"));
  send({ channel: "artcraft:print:gesture" });
  nowMs += 55_000;
  userActivated = false;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "TabClick", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).not.toHaveBeenCalled();

  // Five minutes of typing in chat beside the app -> zero print windows.
  for (let i = 0; i < 30; i++) {
    nowMs += 10_000;
    userActivated = true;
    host.dispatchEvent(trustedEvent("keydown"));
    send({ channel: "artcraft:print:gesture" });
    send({
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 10 + i,
      title: "ChatSpam",
      bytes: pdfHeader,
    });
  }
  await flushMicrotasks();
  expect(printSheets).not.toHaveBeenCalled();

  handle.disconnect();
});

it("allows exactly one direct print per click, clears gestures on hide, and prevents another app from pushing out a confirm notice", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const otherGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = { contentWindow: guest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const otherFrame = { contentWindow: otherGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://wordcraft.artcraft.invalid";
  const otherOrigin = "t3code://gridcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = true;
  let visible = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const otherUi = createTestNotifier();
  const printSheets = vi.fn(async () => {});
  const renderPdf = async () => ({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
  });

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => visible, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });
  const otherHandle = connectEditorPrint(host, otherFrame, "gridcraft", otherOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: otherUi.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const send = (data: Record<string, unknown>, src = guest, orig = origin) =>
    host.dispatchEvent(Object.assign(new Event("message"), { source: src, origin: orig, data }));

  // Single click at t=0: print at 0s succeeds; attempts at 2s (while activation still true) and 63s ask via notice.
  send({ channel: "artcraft:print:gesture" });
  send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "P1", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  nowMs += 2_000;
  send({ channel: "artcraft:print:gesture" });
  send({ channel: "artcraft:print", kind: "pdf", jobId: 2, title: "P2", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);
  expect(ui.counts().confirmOpened).toBe(1);

  // Another app's notice queues behind WordCraft's existing confirm notice (never pushes it out).
  send(
    { channel: "artcraft:print", kind: "pdf", jobId: 20, title: "OtherDoc", bytes: pdfHeader },
    otherGuest,
    otherOrigin,
  );
  await flushMicrotasks();
  expect(otherUi.counts().confirmOpened).toBe(0);

  // Hiding WordCraft clears its notice and promotes GridCraft's queued notice.
  nowMs += 10_000;
  userActivated = true;
  send({ channel: "artcraft:print:gesture" });
  visible = false;
  handle.onHidden();
  expect(otherUi.counts().confirmOpened).toBe(1);
  otherUi.triggerConfirmDismiss();
  visible = true;
  userActivated = false;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 4, title: "AfterHide", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  handle.disconnect();
  otherHandle.disconnect();
});

it("releases immediately when print() emits neither beforeprint nor afterprint, and keeps Cancel when only afterprint is missing", async () => {
  const coordinator = createPrintCoordinator();
  const revoked: string[] = [];
  let createdCount = 0;
  using _create = vi
    .spyOn(URL, "createObjectURL")
    .mockImplementation(() => `blob:t3code://app/sheet-${++createdCount}`);
  using _revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });

  const makeFakeDoc = (fireBeforePrint: boolean) => {
    let removed = false;
    const contentWindow = Object.assign(new EventTarget(), {
      focus: vi.fn(),
      print: () => {
        if (fireBeforePrint) contentWindow.dispatchEvent(new Event("beforeprint"));
      },
    }) as unknown as Window;
    const fakeFrame = Object.assign(new EventTarget(), {
      srcdoc: "",
      tabIndex: 0,
      contentWindow,
      contentDocument: { images: [] },
      setAttribute: () => {},
      remove: () => {
        removed = true;
      },
    });
    const fakeDoc = {
      body: {
        appendChild: () => {
          queueMicrotask(() => fakeFrame.dispatchEvent(new Event("load")));
        },
      },
      createElement: () => fakeFrame,
    } as unknown as Document;
    return { fakeDoc, isRemoved: () => removed };
  };

  // Neither beforeprint nor afterprint: releases at once with print-not-started.
  const noStart = makeFakeDoc(false);
  await expect(
    printSheetsInHost(
      noStart.fakeDoc,
      "NoStart",
      { widthPt: 612, heightPt: 792 },
      [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
      { coordinator },
    ),
  ).rejects.toMatchObject({ reason: "print-not-started" });
  expect(noStart.isRemoved()).toBe(true);
  expect(coordinator.activePrint).toBeUndefined();

  // Only beforeprint fires (afterprint missing): pages stay alive until Cancel aborts and releases.
  const missingAfter = makeFakeDoc(true);
  const controller = new AbortController();
  const onWaitingForAfterPrint = vi.fn();
  const pending = printSheetsInHost(
    missingAfter.fakeDoc,
    "OpenDialog",
    { widthPt: 612, heightPt: 792 },
    [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    {
      coordinator,
      signal: controller.signal,
      onWaitingForAfterPrint,
    },
  );
  await flushMicrotasks();
  expect(onWaitingForAfterPrint).toHaveBeenCalledTimes(1);
  expect(missingAfter.isRemoved()).toBe(false);
  expect(coordinator.activePrint).toBeDefined();

  controller.abort();
  await pending;
  expect(missingAfter.isRemoved()).toBe(true);
  expect(coordinator.activePrint).toBeUndefined();
  expect(revoked).toEqual(["blob:t3code://app/sheet-1", "blob:t3code://app/sheet-2"]);
});

it("limits error notices on guest floods and shows no notices for a hidden app", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = { contentWindow: guest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let visible = true;
  const ui = createTestNotifier();
  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => visible, {
    coordinator: createPrintCoordinator(),
    notifier: ui.notifier,
    now: () => 1_000,
    hasUserActivation: () => true,
  });

  // 1,000 malformed guest messages must not create 1,000 notices.
  for (let i = 0; i < 1000; i++) {
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: {
          channel: "artcraft:print",
          kind: "pdf",
          jobId: i,
          title: "Bad",
          bytes: new ArrayBuffer(0),
        },
      }),
    );
  }
  expect(ui.failures.length).toBeGreaterThan(0);
  expect(ui.failures.length).toBeLessThanOrEqual(3);

  // A hidden app shows no notices at all.
  const hiddenUi = createTestNotifier();
  visible = false;
  const hiddenHandle = connectEditorPrint(
    host,
    frame,
    "gridcraft",
    "t3code://gridcraft.artcraft.invalid",
    () => false,
    {
      coordinator: createPrintCoordinator(),
      notifier: hiddenUi.notifier,
      now: () => 1_000,
      hasUserActivation: () => true,
    },
  );
  for (let i = 0; i < 10; i++) {
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin: "t3code://gridcraft.artcraft.invalid",
        data: {
          channel: "artcraft:print",
          kind: "pdf",
          jobId: i,
          title: "Hidden",
          bytes: pdfHeader,
        },
      }),
    );
  }
  expect(hiddenUi.failures).toEqual([]);

  handle.disconnect();
  hiddenHandle.disconnect();
});

it("does not count cancelled prints toward the burst limit, offers one-click print after >60s, and returns focus after printing", async () => {
  const doc = { activeElement: null as unknown };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestFocus = vi.fn();
  const frameFocus = vi.fn();
  const guest = { postMessage: vi.fn(), focus: guestFocus } as unknown as Window;
  const frame = { contentWindow: guest, focus: frameFocus } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 1_000;
  let userActivated = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const fakeSheet: PrintableSheet = { widthPt: 612, heightPt: 792, turned: false, png: letterPng };
  let slowMode = true;
  const renderPdf = vi.fn(async (_bytes: ArrayBuffer, opts?: { signal?: AbortSignal }) => {
    if (!slowMode) return { paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] };
    return await new Promise<{
      paper: { widthPt: number; heightPt: number };
      sheets: readonly PrintableSheet[];
    }>((_, reject) => {
      opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  });
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
    maxPrintsPerWindow: 2,
    burstWindowMs: 30_000,
  });

  const send = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data,
      }),
    );

  // Cancel 3 prints in a row: none should count toward maxPrintsPerWindow=2.
  for (let i = 1; i <= 3; i++) {
    nowMs += 6_000;
    userActivated = true;
    send({ channel: "artcraft:print", kind: "pdf", jobId: i, title: `C${i}`, bytes: pdfHeader });
    await flushMicrotasks();
    ui.triggerCancel();
    await flushMicrotasks();
  }

  // Two real prints still succeed, and focus returns to the app frame after each print.
  slowMode = false;
  nowMs += 6_000;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 10, title: "R1", bytes: pdfHeader });
  await flushMicrotasks();
  nowMs += 6_000;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 11, title: "R2", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);
  // 3 cancelled prints + 2 completed prints all returned focus to the app frame.
  expect(frameFocus).toHaveBeenCalledTimes(5);
  expect(guestFocus).toHaveBeenCalledTimes(5);
  expect(ui.failures).toEqual([]);

  // Export taking >60s offers a one-click Print prompt naming the document.
  nowMs += 35_000;
  userActivated = true;
  send({ channel: "artcraft:print:gesture" });
  nowMs += 65_000;
  userActivated = false;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 12, title: "VerySlow", bytes: pdfHeader });
  await flushMicrotasks();
  expect(ui.failures).toEqual([]);
  expect(printSheets).toHaveBeenCalledTimes(2);
  expect(ui.counts().confirmOpened).toBe(1);
  expect(ui.confirms.at(-1)?.title).toContain("VerySlow");
  expect(ui.confirms.at(-1)?.description).toContain("over a minute");

  nowMs += 600;
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(3);

  handle.disconnect();
});

function trustedEvent(type: string): Event {
  const ev = new Event(type);
  Object.defineProperty(ev, "isTrusted", { value: true });
  return ev;
}

it("blocks chat click + guest window.focus() and 5 minutes of chat typing with zero print windows and at most one notice", async () => {
  const chatInput = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const doc = { activeElement: chatInput as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: vi.fn(),
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = false;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf: async () => ({
      paper: { widthPt: 612, heightPt: 792 },
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    }),
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const sendPrint = (jobId: number, title = "Doc") =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel: "artcraft:print", kind: "pdf", jobId, title, bytes: pdfHeader },
      }),
    );

  // 1. User clicks in chat, hostile guest steals focus via window.focus() and sends print.
  userActivated = true;
  host.dispatchEvent(trustedEvent("pointerdown"));
  doc.activeElement = frame; // simulated guest window.focus()
  sendPrint(1, "Report");
  await flushMicrotasks();
  expect(printSheets).not.toHaveBeenCalled();
  expect(ui.counts().confirmOpened).toBe(1);
  expect(ui.confirms.at(-1)?.title).toContain("Report");

  // 2. Five minutes of typing in chat while hostile guest repeatedly focuses itself and prints.
  for (let i = 0; i < 30; i++) {
    nowMs += 10_000;
    doc.activeElement = chatInput;
    userActivated = true;
    host.dispatchEvent(trustedEvent("keydown"));
    doc.activeElement = frame;
    sendPrint(10 + i, `Spam ${i}`);
  }
  await flushMicrotasks();
  expect(printSheets).not.toHaveBeenCalled();
  expect(ui.counts().confirmOpened).toBe(1);

  handle.disconnect();
});

it("prevents one click from opening two print windows across guest reload or a second app within 5s", async () => {
  const doc = { activeElement: null as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const wcGuest1 = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const wcGuest2 = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const gcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const wcFrame1 = { contentWindow: wcGuest1, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const wcFrame2 = { contentWindow: wcGuest2, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const gcFrame = { contentWindow: gcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const wcOrigin = "t3code://wordcraft.artcraft.invalid";
  const gcOrigin = "t3code://gridcraft.artcraft.invalid";

  let nowMs = 20_000;
  let userActivated = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const printSheets = vi.fn(async () => {});
  const renderPdf = async () => ({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
  });

  // 1. WordCraft prints #1 from one real guest click, then reloads within 5s and prints again.
  let wcHandle = connectEditorPrint(host, wcFrame1, "wordcraft", wcOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });
  doc.activeElement = wcFrame1;
  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: wcGuest1,
      origin: wcOrigin,
      data: { channel: "artcraft:print", kind: "pdf", jobId: 1, title: "Doc1", bytes: pdfHeader },
    }),
  );
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  nowMs += 1_500;
  wcHandle.disconnect();
  wcHandle = connectEditorPrint(host, wcFrame2, "wordcraft", wcOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });
  nowMs += 600; // 2.1s after original click, Chromium activation still true
  doc.activeElement = wcFrame2;
  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: wcGuest2,
      origin: wcOrigin,
      data: {
        channel: "artcraft:print",
        kind: "pdf",
        jobId: 2,
        title: "Reloaded",
        bytes: pdfHeader,
      },
    }),
  );
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  // 2. Second app (GridCraft) tries to reuse the same click within 5s.
  const gcHandle = connectEditorPrint(host, gcFrame, "gridcraft", gcOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });
  nowMs += 500; // 2.6s after original click
  doc.activeElement = gcFrame;
  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: gcGuest,
      origin: gcOrigin,
      data: {
        channel: "artcraft:print",
        kind: "pdf",
        jobId: 3,
        title: "SecondApp",
        bytes: pdfHeader,
      },
    }),
  );
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  wcHandle.disconnect();
  gcHandle.disconnect();
});

it("offers one-click Print instead of 'blocked' when reprinting 0.5-3.5s after Cancel, and prints Print button straight from chat after 6s", async () => {
  const chatInput = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const doc = { activeElement: null as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: vi.fn(),
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 20_000;
  let userActivated = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const printSheets = vi.fn(async () => {});
  const renderPdf = async () => ({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
  });

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const send = (data: Record<string, unknown>) =>
    host.dispatchEvent(Object.assign(new Event("message"), { source: guest, origin, data }));

  // 1. Cmd+P -> print closes -> Cmd+P again 0.5, 1.5, 2.5, 3.5s later -> one-click Print notice, never blocked.
  doc.activeElement = frame;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "Notes", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  for (const deltaMs of [500, 1_000, 1_000, 1_000]) {
    nowMs += deltaMs;
    send({ channel: "artcraft:print", kind: "pdf", jobId: 2, title: "Notes", bytes: pdfHeader });
    await flushMicrotasks();
    expect(ui.failures).toEqual([]);
    expect(ui.counts().confirmOpened).toBe(1);
    expect(ui.confirms.at(-1)?.title).toContain("Notes");
  }
  nowMs += 600;
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);

  // 2. Focus is in chat, user clicks app's own Print button directly before focus moves, 6s export -> one-click notice, never blocked.
  nowMs += 10_000;
  doc.activeElement = chatInput;
  userActivated = true;
  send({ channel: "artcraft:print:gesture" });
  nowMs += 6_000;
  userActivated = false;
  doc.activeElement = frame;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 3, title: "FromChat", bytes: pdfHeader });
  await flushMicrotasks();
  expect(ui.failures).toEqual([]);
  expect(ui.counts().confirmOpened).toBe(2);
  expect(ui.confirms.at(-1)?.title).toContain("FromChat");
  nowMs += 600;
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(3);

  // 3. Confirmed prints via the notice are never limited by the 3-per-30s direct-print burst cap.
  for (let i = 4; i <= 6; i++) {
    nowMs += 1_000;
    userActivated = false;
    send({
      channel: "artcraft:print",
      kind: "pdf",
      jobId: i,
      title: `Confirmed ${i}`,
      bytes: pdfHeader,
    });
    nowMs += 600;
    ui.triggerConfirmPrint();
    await flushMicrotasks();
  }
  expect(ui.failures).toEqual([]);
  expect(printSheets).toHaveBeenCalledTimes(6);

  // 4. A file drop on Desktop counts as Desktop input and prevents direct print within 5s.
  nowMs += 10_000;
  doc.activeElement = frame;
  userActivated = true;
  host.dispatchEvent(trustedEvent("drop"));
  nowMs += 500;
  send({
    channel: "artcraft:print",
    kind: "pdf",
    jobId: 7,
    title: "AfterDrop",
    bytes: pdfHeader,
  });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(6);
  expect(ui.confirms.at(-1)?.title).toContain("AfterDrop");

  handle.disconnect();
});

it("preserves focus in chat after a slow print instead of stealing keyboard focus back to the app", async () => {
  const chatInput = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const doc = { activeElement: null as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestFocus = vi.fn();
  const frameFocus = vi.fn();
  const guest = { postMessage: vi.fn(), focus: guestFocus } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: frameFocus,
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  doc.activeElement = frame;
  const origin = "t3code://wordcraft.artcraft.invalid";

  const renderDeferred = Promise.withResolvers<{
    paper: { widthPt: number; heightPt: number };
    sheets: readonly PrintableSheet[];
  }>();
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf: () => renderDeferred.promise,
    printSheets: async () => {
      // Simulate print dialog taking and releasing focus back to body.
      doc.activeElement = doc.body;
    },
    coordinator,
    notifier: ui.notifier,
    now: () => 20_000,
    hasUserActivation: () => true,
  });

  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: guest,
      origin,
      data: { channel: "artcraft:print", kind: "pdf", jobId: 1, title: "Slow", bytes: pdfHeader },
    }),
  );
  await flushMicrotasks();

  // While preparing, the person clicks into chat and types there.
  doc.activeElement = chatInput;
  renderDeferred.resolve({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
  });
  await flushMicrotasks();

  expect(chatInput.focus).toHaveBeenCalledTimes(1);
  expect(frameFocus).not.toHaveBeenCalled();
  expect(guestFocus).not.toHaveBeenCalled();

  handle.disconnect();
});

it("requires frame focus for direct print and clears stored clicks on later Desktop input or focus leaving the app", async () => {
  const otherIframe = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const chatInput = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const doc = { activeElement: otherIframe as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: vi.fn(),
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 20_000;
  let userActivated = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf: async () => ({
      paper: { widthPt: 612, heightPt: 792 },
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    }),
    printSheets,
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => userActivated,
  });

  const send = (data: Record<string, unknown>) =>
    host.dispatchEvent(Object.assign(new Event("message"), { source: guest, origin, data }));

  // 1. Click in another iframe (MCP app/HTML render): activeElement !== frame -> must NOT print directly.
  send({ channel: "artcraft:print:gesture" });
  send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "OtherFrame", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).not.toHaveBeenCalled();
  expect(ui.counts().confirmOpened).toBe(1);
  ui.triggerConfirmDismiss();

  // 2. Click inside WordCraft, then move to chat and type for 40s -> stored click must be cleared.
  nowMs += 10_000;
  doc.activeElement = frame;
  userActivated = true;
  send({ channel: "artcraft:print:gesture" });

  nowMs += 1_000;
  doc.activeElement = chatInput;
  host.dispatchEvent(new Event("focusin"));
  nowMs += 39_000;
  host.dispatchEvent(trustedEvent("keydown"));
  userActivated = false;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 2, title: "StaleClick", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).not.toHaveBeenCalled();

  handle.disconnect();
});

async function attachRealToastStore(doc: Document) {
  const { createRequire } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const require = createRequire(import.meta.url);
  const storePath = join(dirname(require.resolve("@base-ui/react/toast")), "store.mjs");
  const { ToastStore } = (await import(pathToFileURL(storePath).href)) as {
    ToastStore: new (initialState: Record<string, unknown>) => {
      state: {
        toasts: Array<{
          id: string;
          title?: unknown;
          description?: unknown;
          transitionStatus?: string;
          onClose?: () => void;
          actionProps?: { onClick?: () => void };
          data?: { onClose?: () => void };
        }>;
      };
      addToast: (options: Record<string, unknown>) => string;
      updateToast: (id: string, updates: Record<string, unknown>) => void;
      closeToast: (id?: string) => void;
      promiseToast: (
        promise: Promise<unknown>,
        options: Record<string, unknown>,
      ) => Promise<unknown>;
      disposeEffect: () => () => void;
    };
  };
  const prevDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: doc,
  });
  const { toastManager } = await import("../ui/toast");
  const store = new ToastStore({
    timeout: 5000,
    limit: 3,
    viewport: null,
    toasts: [],
    hovering: false,
    focused: false,
    isWindowFocused: true,
    prevFocusElement: null,
  });
  const dispose = store.disposeEffect();
  const unsubscribe = toastManager[" subscribe"](({ action, options }) => {
    const opts = options as Record<string, unknown>;
    const id = opts.id as string | undefined;
    if (action === "promise" && opts.promise) {
      void store.promiseToast(opts.promise as Promise<unknown>, opts);
    } else if (action === "update" && id) {
      store.updateToast(id, opts.updates as Record<string, unknown>);
    } else if (action === "close") {
      store.closeToast(id);
    } else {
      store.addToast(opts);
    }
  });
  return {
    store,
    toastManager,
    activeToasts: () => store.state.toasts.filter((t) => t.transitionStatus !== "ending"),
    clickX: (id: string) => {
      const toast = store.state.toasts.find((t) => t.id === id);
      toast?.data?.onClose?.();
      toastManager.close(id);
    },
    cleanup: () => {
      unsubscribe();
      dispose();
      if (prevDocument === undefined) {
        Reflect.deleteProperty(globalThis, "document");
      } else {
        Object.defineProperty(globalThis, "document", {
          configurable: true,
          writable: true,
          value: prevDocument,
        });
      }
    },
  };
}

it("closes Preparing on Cancel and restores focus on X, swipe, and Escape against the real Base UI toast store", async () => {
  const doc = { activeElement: null as unknown, body: {} as Element };
  const realToast = await attachRealToastStore(doc as unknown as Document);
  try {
    const toastCloseBtn = {
      focus: vi.fn(),
      isConnected: true,
      closest: (sel: string) => (sel.includes("toast") ? {} : null),
    } as unknown as HTMLElement;
    const toastCancelBtn = {
      focus: vi.fn(),
      isConnected: true,
      closest: (sel: string) => (sel.includes("toast") ? {} : null),
    } as unknown as HTMLElement;
    const host = Object.assign(new EventTarget(), {
      document: doc as unknown as Document,
    }) as unknown as Window;
    const guestFocus = vi.fn();
    const frameFocus = vi.fn();
    const guest = { postMessage: vi.fn(), focus: guestFocus } as unknown as Window;
    const frame = {
      contentWindow: guest,
      focus: frameFocus,
      isConnected: true,
    } as unknown as HTMLIFrameElement;
    const origin = "t3code://wordcraft.artcraft.invalid";

    let nowMs = 20_000;
    let userActivated = true;
    const coordinator = createPrintCoordinator();
    const renderDeferred = Promise.withResolvers<{
      paper: { widthPt: number; heightPt: number };
      sheets: readonly PrintableSheet[];
    }>();
    const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
      renderPdf: () => renderDeferred.promise,
      printSheets: vi.fn(async () => {}),
      coordinator,
      now: () => nowMs,
      hasUserActivation: () => userActivated,
    });

    const send = (data: Record<string, unknown>) =>
      host.dispatchEvent(Object.assign(new Event("message"), { source: guest, origin, data }));

    // 1. Cancel on "Preparing to print" must remove the toast from the real Base UI store.
    doc.activeElement = frame;
    send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "LongDoc", bytes: pdfHeader });
    await flushMicrotasks();
    const preparingToast = realToast.activeToasts()[0];
    expect(preparingToast?.title).toBe("Preparing to print");
    doc.activeElement = toastCancelBtn;
    preparingToast!.actionProps?.onClick?.();
    await flushMicrotasks();
    expect(realToast.activeToasts()).toHaveLength(0);
    expect(coordinator.activeController).toBeUndefined();
    expect(frameFocus).toHaveBeenCalledTimes(1);

    // 2. X on the Print notice must clear pendingConfirm, remove the toast, and return focus to the app.
    nowMs += 1_000;
    userActivated = false;
    doc.activeElement = frame;
    host.dispatchEvent(new Event("blur"));
    send({ channel: "artcraft:print", kind: "pdf", jobId: 2, title: "ClickX", bytes: pdfHeader });
    const noticeX = realToast.activeToasts()[0];
    expect(noticeX?.title).toContain("ClickX");
    doc.activeElement = toastCloseBtn;
    realToast.clickX(noticeX!.id);
    expect(realToast.activeToasts()).toHaveLength(0);
    expect(coordinator.pendingConfirm).toBeUndefined();
    expect(frameFocus).toHaveBeenCalledTimes(2);
    expect(guestFocus).toHaveBeenCalledTimes(2);

    // 3. Swipe on the Print notice closes via store.closeToast, resets state, and returns focus.
    doc.activeElement = frame;
    send({ channel: "artcraft:print", kind: "pdf", jobId: 3, title: "SwipeMe", bytes: pdfHeader });
    const noticeSwipe = realToast.activeToasts()[0];
    expect(noticeSwipe?.title).toContain("SwipeMe");
    doc.activeElement = toastCloseBtn;
    realToast.store.closeToast(noticeSwipe!.id);
    expect(realToast.activeToasts()).toHaveLength(0);
    expect(coordinator.pendingConfirm).toBeUndefined();
    expect(frameFocus).toHaveBeenCalledTimes(3);

    // 4. Escape on the Print notice closes via store.closeToast and allows the next Cmd+P to open a fresh toast.
    doc.activeElement = frame;
    send({ channel: "artcraft:print", kind: "pdf", jobId: 4, title: "EscapeMe", bytes: pdfHeader });
    const noticeEsc = realToast.activeToasts()[0];
    expect(noticeEsc?.title).toContain("EscapeMe");
    doc.activeElement = toastCloseBtn;
    realToast.store.closeToast(noticeEsc!.id);
    expect(realToast.activeToasts()).toHaveLength(0);
    expect(coordinator.pendingConfirm).toBeUndefined();
    expect(frameFocus).toHaveBeenCalledTimes(4);

    send({ channel: "artcraft:print", kind: "pdf", jobId: 5, title: "Retry", bytes: pdfHeader });
    expect(realToast.activeToasts()).toHaveLength(1);
    expect(realToast.activeToasts()[0]?.title).toContain("Retry");

    handle.disconnect();
  } finally {
    realToast.cleanup();
  }
});

it("never drops honest prints silently across >60s away, hidden failure, recent chat click, or queued second-app notice", async () => {
  vi.useFakeTimers();
  try {
    const doc = { activeElement: null as unknown, body: {} };
    const host = Object.assign(new EventTarget(), {
      document: doc as unknown as Document,
    }) as unknown as Window;
    const wcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
    const gcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
    const wcFrame = { contentWindow: wcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
    const gcFrame = { contentWindow: gcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
    const wcOrigin = "t3code://wordcraft.artcraft.invalid";
    const gcOrigin = "t3code://gridcraft.artcraft.invalid";

    let nowMs = 20_000;
    let userActivated = true;
    let wcVisible = true;
    let gcVisible = false;
    const coordinator = createPrintCoordinator();
    const wcUi = createTestNotifier();
    const gcUi = createTestNotifier();
    const wcPrint = vi.fn(async () => {});
    const fakeSheet: PrintableSheet = {
      widthPt: 612,
      heightPt: 792,
      turned: false,
      png: letterPng,
    };

    let renderDeferred = Promise.withResolvers<{
      paper: { widthPt: number; heightPt: number };
      sheets: readonly PrintableSheet[];
    }>();
    const wcHandle = connectEditorPrint(host, wcFrame, "wordcraft", wcOrigin, () => wcVisible, {
      renderPdf: () => renderDeferred.promise,
      printSheets: wcPrint,
      coordinator,
      notifier: wcUi.notifier,
      now: () => nowMs,
      hasUserActivation: () => userActivated,
      pendingReturnTimeoutMs: 5_000,
    });
    const gcHandle = connectEditorPrint(host, gcFrame, "gridcraft", gcOrigin, () => gcVisible, {
      renderPdf: async () => ({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] }),
      printSheets: vi.fn(async () => {}),
      coordinator,
      notifier: gcUi.notifier,
      now: () => nowMs,
      hasUserActivation: () => userActivated,
    });

    const send = (source: Window, origin: string, data: Record<string, unknown>) =>
      host.dispatchEvent(Object.assign(new Event("message"), { source, origin, data }));

    // 6a. Away >60s (5s in test) after pages are ready -> frees pages, shows missed-print note on return.
    doc.activeElement = wcFrame;
    send(wcGuest, wcOrigin, {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 1,
      title: "ExpiredDoc",
      bytes: pdfHeader,
    });
    await flushMicrotasks();
    wcVisible = false;
    wcHandle.onHidden();
    renderDeferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(wcUi.failures).toEqual([]); // still hidden -> no notice yet
    wcVisible = true;
    wcHandle.onVisible();
    expect(wcUi.failures.length).toBe(1);
    expect(wcUi.failures[0]!.description).toContain("ExpiredDoc");

    // 6b. Export/render fails while hidden -> zero notice while hidden, shown on return.
    nowMs += 15_000;
    doc.activeElement = wcFrame;
    renderDeferred = Promise.withResolvers();
    send(wcGuest, wcOrigin, {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 2,
      title: "BrokenDoc",
      bytes: pdfHeader,
    });
    await flushMicrotasks();
    wcVisible = false;
    wcHandle.onHidden();
    renderDeferred.reject(new Error("corrupt"));
    await flushMicrotasks();
    expect(wcUi.failures).toHaveLength(1); // none while hidden
    wcVisible = true;
    wcHandle.onVisible();
    expect(wcUi.failures).toHaveLength(2);

    // 6c. Print clicked 2s after a chat message, 6s export, tab left meanwhile -> notice on return.
    nowMs += 15_000;
    host.dispatchEvent(trustedEvent("keydown"));
    nowMs += 2_000;
    doc.activeElement = wcFrame;
    send(wcGuest, wcOrigin, { channel: "artcraft:print:gesture" });
    nowMs += 1_000;
    wcVisible = false;
    wcHandle.onHidden();
    nowMs += 5_000;
    userActivated = false;
    send(wcGuest, wcOrigin, {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 3,
      title: "AfterChatHidden",
      bytes: pdfHeader,
    });
    await flushMicrotasks();
    wcVisible = true;
    wcHandle.onVisible();
    expect(wcUi.confirms.at(-1)?.title).toContain("AfterChatHidden");
    wcUi.triggerConfirmDismiss();

    // 6d. Another app's notice is open when WordCraft returns -> queued and shown as soon as GridCraft clears.
    nowMs += 15_000;
    wcVisible = true;
    gcVisible = true;
    doc.activeElement = wcFrame;
    userActivated = true;
    renderDeferred = Promise.withResolvers();
    send(wcGuest, wcOrigin, {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 4,
      title: "QueuedDoc",
      bytes: pdfHeader,
    });
    await flushMicrotasks();
    wcVisible = false;
    wcHandle.onHidden();
    renderDeferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
    await flushMicrotasks();

    // GridCraft opens a confirm notice.
    userActivated = false;
    send(gcGuest, gcOrigin, {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 5,
      title: "GridNotice",
      bytes: pdfHeader,
    });
    expect(gcUi.counts().confirmOpened).toBe(1);

    // WordCraft returns BEFORE GridCraft clears its notice (effect order race).
    wcVisible = true;
    wcHandle.onVisible();
    gcVisible = false;
    gcHandle.onHidden();
    expect(wcUi.confirms.at(-1)?.title).toContain("QueuedDoc");

    wcHandle.disconnect();
    gcHandle.disconnect();
  } finally {
    vi.useRealTimers();
  }
});

it("restores focus to the app after the notice's Print button and keeps focus in chat after Cancel on Preparing", async () => {
  const chatInput = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const toastBtn = {
    focus: vi.fn(),
    isConnected: true,
    closest: (sel: string) => (sel.includes("toast") ? {} : null),
  } as unknown as HTMLElement;
  const doc = { activeElement: null as unknown, body: {} as Element };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestFocus = vi.fn();
  const frameFocus = vi.fn();
  const guest = { postMessage: vi.fn(), focus: guestFocus } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: frameFocus,
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 20_000;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const fakeSheet: PrintableSheet = { widthPt: 612, heightPt: 792, turned: false, png: letterPng };
  let renderDeferred:
    | ReturnType<
        typeof Promise.withResolvers<{
          paper: { widthPt: number; heightPt: number };
          sheets: readonly PrintableSheet[];
        }>
      >
    | undefined;

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf: () =>
      renderDeferred
        ? renderDeferred.promise
        : Promise.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] }),
    printSheets: async (_d, _t, _p, _s, opts) => {
      opts?.onBeforePrintDialog?.();
      doc.activeElement = doc.body;
    },
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => false,
  });

  // 7a. Clicking Print on the notice (focus is on toast button / body) must return focus to the app frame.
  doc.activeElement = doc.body;
  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: guest,
      origin,
      data: {
        channel: "artcraft:print",
        kind: "pdf",
        jobId: 1,
        title: "NoticeDoc",
        bytes: pdfHeader,
      },
    }),
  );
  nowMs += 600; // past 500ms accidental-click guard
  doc.activeElement = toastBtn;
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(frameFocus).toHaveBeenCalledTimes(1);
  expect(guestFocus).toHaveBeenCalledTimes(1);

  // 7b. Cancel on "Preparing to print" after moving to chat must keep focus in chat, NOT jump into the app.
  nowMs += 1_000;
  renderDeferred = Promise.withResolvers();
  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: guest,
      origin,
      data: {
        channel: "artcraft:print",
        kind: "pdf",
        jobId: 2,
        title: "CancelDoc",
        bytes: pdfHeader,
      },
    }),
  );
  nowMs += 600;
  doc.activeElement = frame;
  ui.triggerConfirmPrint();
  await flushMicrotasks();

  // User moves to chat while preparing, then clicks Cancel on the toast.
  doc.activeElement = chatInput;
  host.dispatchEvent(new Event("focusin"));
  doc.activeElement = toastBtn;
  ui.triggerCancel();
  await flushMicrotasks();
  expect(chatInput.focus).toHaveBeenCalledTimes(1);
  expect(frameFocus).toHaveBeenCalledTimes(1); // did NOT jump back to app!

  handle.disconnect();
});

it("never drops prints silently when leaving a notice, tabbing away twice during export, or exporting >60s while away", async () => {
  const doc = { activeElement: null as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const wcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const gcGuest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const wcFrame = { contentWindow: wcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const gcFrame = { contentWindow: gcGuest, focus: vi.fn() } as unknown as HTMLIFrameElement;
  const wcOrigin = "t3code://wordcraft.artcraft.invalid";
  const gcOrigin = "t3code://gridcraft.artcraft.invalid";

  let nowMs = 20_000;
  let wcVisible = true;
  let gcVisible = true;
  const coordinator = createPrintCoordinator();
  const wcUi = createTestNotifier();
  const gcUi = createTestNotifier();
  const fakeSheet: PrintableSheet = { widthPt: 612, heightPt: 792, turned: false, png: letterPng };

  const wcHandle = connectEditorPrint(host, wcFrame, "wordcraft", wcOrigin, () => wcVisible, {
    renderPdf: async () => ({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] }),
    printSheets: vi.fn(async () => {}),
    coordinator,
    notifier: wcUi.notifier,
    now: () => nowMs,
    hasUserActivation: () => false,
  });
  const gcHandle = connectEditorPrint(host, gcFrame, "gridcraft", gcOrigin, () => gcVisible, {
    renderPdf: async () => ({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] }),
    printSheets: vi.fn(async () => {}),
    coordinator,
    notifier: gcUi.notifier,
    now: () => nowMs,
    hasUserActivation: () => false,
  });

  const send = (source: Window, origin: string, data: Record<string, unknown>) =>
    host.dispatchEvent(Object.assign(new Event("message"), { source, origin, data }));

  // 2a. Leaving while the Print notice shows (including second app's notice) saves a "wasn't printed" note for return.
  send(wcGuest, wcOrigin, {
    channel: "artcraft:print",
    kind: "pdf",
    jobId: 1,
    title: "LeftNotice",
    bytes: pdfHeader,
  });
  send(gcGuest, gcOrigin, {
    channel: "artcraft:print",
    kind: "pdf",
    jobId: 2,
    title: "SecondNotice",
    bytes: pdfHeader,
  });
  expect(wcUi.counts().confirmOpened).toBe(1);
  wcVisible = false;
  wcHandle.onHidden();
  expect(gcUi.counts().confirmOpened).toBe(1);
  gcVisible = false;
  gcHandle.onHidden();

  wcVisible = true;
  wcHandle.onVisible();
  expect(wcUi.failures.at(-1)?.description).toContain("LeftNotice");
  gcVisible = true;
  gcHandle.onVisible();
  expect(gcUi.failures.at(-1)?.description).toContain("SecondNotice");

  // 2b. Tab away, back, and away again during a 6s export -> hint survives and notice shows on return.
  nowMs += 15_000;
  doc.activeElement = wcFrame;
  send(wcGuest, wcOrigin, { channel: "artcraft:print:gesture" });
  nowMs += 1_000;
  wcVisible = false;
  wcHandle.onHidden();
  nowMs += 1_000;
  wcVisible = true;
  wcHandle.onVisible();
  nowMs += 1_000;
  wcVisible = false;
  wcHandle.onHidden();
  nowMs += 3_000;
  send(wcGuest, wcOrigin, {
    channel: "artcraft:print",
    kind: "pdf",
    jobId: 3,
    title: "TwoSwitches",
    bytes: pdfHeader,
  });
  await flushMicrotasks();
  wcVisible = true;
  wcHandle.onVisible();
  expect(wcUi.confirms.at(-1)?.title).toContain("TwoSwitches");
  wcUi.triggerConfirmDismiss();

  // 2c. Export over 60s that finishes while away -> saves a "wasn't printed" note shown on return.
  nowMs += 15_000;
  doc.activeElement = wcFrame;
  send(wcGuest, wcOrigin, { channel: "artcraft:print:gesture" });
  nowMs += 1_000;
  wcVisible = false;
  wcHandle.onHidden();
  nowMs += 65_000;
  send(wcGuest, wcOrigin, {
    channel: "artcraft:print",
    kind: "pdf",
    jobId: 4,
    title: "OverMinuteAway",
    bytes: pdfHeader,
  });
  await flushMicrotasks();
  wcVisible = true;
  wcHandle.onVisible();
  expect(wcUi.failures.at(-1)?.description).toContain("OverMinuteAway");

  wcHandle.disconnect();
  gcHandle.disconnect();
});

it("keeps chat focus after clicking Print on the notice and tracks clicks into the app frame via window blur", async () => {
  const chatInput = { focus: vi.fn(), isConnected: true } as unknown as HTMLElement;
  const toastBtn = {
    focus: vi.fn(),
    isConnected: true,
    closest: (sel: string) => (sel.includes("toast") ? {} : null),
  } as unknown as HTMLElement;
  const doc = { activeElement: null as unknown, body: {} as Element };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guestFocus = vi.fn();
  const frameFocus = vi.fn();
  const guest = { postMessage: vi.fn(), focus: guestFocus } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: frameFocus,
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 20_000;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const fakeSheet: PrintableSheet = { widthPt: 612, heightPt: 792, turned: false, png: letterPng };
  let renderDeferred:
    | ReturnType<
        typeof Promise.withResolvers<{
          paper: { widthPt: number; heightPt: number };
          sheets: readonly PrintableSheet[];
        }>
      >
    | undefined;

  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => true, {
    renderPdf: () =>
      renderDeferred
        ? renderDeferred.promise
        : Promise.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] }),
    printSheets: async (_d, _t, _p, _s, opts) => {
      opts?.onBeforePrintDialog?.();
      doc.activeElement = doc.body;
    },
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => false,
  });

  const send = (data: Record<string, unknown>) =>
    host.dispatchEvent(Object.assign(new Event("message"), { source: guest, origin, data }));

  // 3a. Cmd+P, type in chat during 6s export, click Print on notice, close dialog -> focus stays in chat.
  doc.activeElement = frame;
  host.dispatchEvent(new Event("blur"));
  send({ channel: "artcraft:print:gesture" });
  nowMs += 1_000;
  doc.activeElement = chatInput;
  host.dispatchEvent(new Event("focusin"));
  host.dispatchEvent(trustedEvent("keydown"));
  nowMs += 5_000;
  send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "ChatExport", bytes: pdfHeader });
  await flushMicrotasks();
  nowMs += 600;
  doc.activeElement = toastBtn;
  ui.triggerConfirmPrint();
  await flushMicrotasks();
  expect(chatInput.focus).toHaveBeenCalledTimes(1);
  expect(frameFocus).not.toHaveBeenCalled();

  // 3b. While Preparing is running: user clicks chat (focusin), then clicks back into the app frame
  // (fires window blur, no focusin and no new message), then clicks Cancel -> focus returns to app, not chat.
  nowMs += 10_000;
  renderDeferred = Promise.withResolvers();
  send({ channel: "artcraft:print", kind: "pdf", jobId: 2, title: "BackToApp", bytes: pdfHeader });
  nowMs += 600;
  doc.activeElement = toastBtn;
  ui.triggerConfirmPrint();
  await flushMicrotasks();

  doc.activeElement = chatInput;
  host.dispatchEvent(new Event("focusin"));
  doc.activeElement = frame;
  host.dispatchEvent(new Event("blur"));
  doc.activeElement = toastBtn;
  ui.triggerCancel();
  await flushMicrotasks();
  expect(frameFocus).toHaveBeenCalledTimes(1);
  expect(guestFocus).toHaveBeenCalledTimes(1);
  expect(chatInput.focus).toHaveBeenCalledTimes(1);

  handle.disconnect();
});

it("always shows saved return notes even within the 3s cooldown or after hitting the failure toast cap", async () => {
  const doc = { activeElement: null as unknown, body: {} };
  const host = Object.assign(new EventTarget(), {
    document: doc as unknown as Document,
  }) as unknown as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const frame = {
    contentWindow: guest,
    focus: vi.fn(),
    isConnected: true,
  } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 20_000;
  let visible = true;
  const coordinator = createPrintCoordinator();
  const ui = createTestNotifier();
  const handle = connectEditorPrint(host, frame, "wordcraft", origin, () => visible, {
    renderPdf: async () => ({
      paper: { widthPt: 612, heightPt: 792 },
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    }),
    printSheets: vi.fn(async () => {}),
    coordinator,
    notifier: ui.notifier,
    now: () => nowMs,
    hasUserActivation: () => false,
  });

  const send = (data: Record<string, unknown>) =>
    host.dispatchEvent(Object.assign(new Event("message"), { source: guest, origin, data }));

  // 1. Leave while Print notice shows, return (note 1), print again, switch away and back within 3s (note 2).
  send({ channel: "artcraft:print", kind: "pdf", jobId: 1, title: "FirstLeave", bytes: pdfHeader });
  visible = false;
  handle.onHidden();
  visible = true;
  handle.onVisible();
  expect(ui.failures).toHaveLength(1);
  expect(ui.failures[0]!.description).toContain("FirstLeave");

  nowMs += 1_000;
  send({
    channel: "artcraft:print",
    kind: "pdf",
    jobId: 2,
    title: "SecondLeave",
    bytes: pdfHeader,
  });
  visible = false;
  handle.onHidden();
  nowMs += 500;
  visible = true;
  handle.onVisible();
  expect(ui.failures).toHaveLength(2);
  expect(ui.failures[1]!.description).toContain("SecondLeave");

  // 2. Ordinary failures remain throttled once the 3-per-10s cap is reached, while a saved return note still shows.
  nowMs += 15_000;
  send({ channel: "artcraft:print", kind: "error", jobId: 3, reason: "empty" });
  send({ channel: "artcraft:print", kind: "error", jobId: 4, reason: "too-large" });
  send({ channel: "artcraft:print", kind: "error", jobId: 5, reason: "too-many-pages" });
  expect(ui.failures).toHaveLength(5);

  // 4th ordinary failure within 10s is still capped.
  send({ channel: "artcraft:print", kind: "error", jobId: 6, reason: "read-failed" });
  expect(ui.failures).toHaveLength(5);

  // Saved return note still shows even though the window cap is already full.
  send({ channel: "artcraft:print", kind: "pdf", jobId: 7, title: "AfterCap", bytes: pdfHeader });
  visible = false;
  handle.onHidden();
  nowMs += 500;
  visible = true;
  handle.onVisible();
  expect(ui.failures).toHaveLength(6);
  expect(ui.failures[5]!.description).toContain("AfterCap");

  // And because the return note was recorded in the recent list, ordinary failures stay capped.
  nowMs += 9_600; // clears the earlier 3 failures at t=36.5s, leaving only AfterCap at t=37s
  send({ channel: "artcraft:print", kind: "error", jobId: 8, reason: "empty" });
  send({ channel: "artcraft:print", kind: "error", jobId: 9, reason: "too-large" });
  expect(ui.failures).toHaveLength(8);
  send({ channel: "artcraft:print", kind: "error", jobId: 10, reason: "too-many-pages" });
  expect(ui.failures).toHaveLength(8); // capped at 3 (AfterCap + empty + too-large)

  handle.disconnect();
});

it("preserves ZWNJ and ZWJ in titles, strips bidi overrides, and never truncates mid-emoji", () => {
  const family = parsePrintMessage("wordcraft", {
    channel: "artcraft:print",
    kind: "pdf",
    title: "👨‍👩‍👧 \u202eمی\u200cخواهم",
    bytes: pdfHeader,
  });
  expect(family?.ok).toBe(true);
  if (family?.ok) {
    expect(family.request.title).toBe("👨‍👩‍👧 می‌خواهم");
  }

  const boundaryEmoji = parsePrintMessage("wordcraft", {
    channel: "artcraft:print",
    kind: "pdf",
    title: `${"a".repeat(119)}👨‍👩‍👧`,
    bytes: pdfHeader,
  });
  expect(boundaryEmoji?.ok).toBe(true);
  if (boundaryEmoji?.ok) {
    expect(boundaryEmoji.request.title).toBe("a".repeat(119));
    // Must never contain an unpaired UTF-16 surrogate.
    expect(boundaryEmoji.request.title).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  }
});

it("provides localized print strings in every non-English translation file", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const translationsDir = resolve(import.meta.dirname, "../../i18n/translations");
  const english = JSON.parse(readFileSync(resolve(translationsDir, "en.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const sampleKeys = [
    "305fd156cb582375", // Couldn't print this document
    "f86fe918f262da6d", // Preparing to print
    "06e16f92d5167de0", // Print "{title}" from {app}?
    "3157741a29e823d1", // "{title}" wasn't printed. Print from {app} again.
  ];
  for (const locale of ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]) {
    const localeMap = JSON.parse(
      readFileSync(resolve(translationsDir, `${locale}.json`), "utf8"),
    ) as Record<string, unknown>;
    for (const key of sampleKeys) {
      expect(localeMap[key], `${locale}.json missing ${key}`).toBeDefined();
      expect(JSON.stringify(localeMap[key]), `${locale}.json left ${key} in English`).not.toBe(
        JSON.stringify(english[key]),
      );
    }
  }
});

it("dismisses Preparing and lets the host paint before window.print() blocks the thread", async () => {
  const coordinator = createPrintCoordinator();
  const events: string[] = [];
  const rafQueue: Array<FrameRequestCallback> = [];
  let nextRafId = 0;
  let createdCount = 0;
  using _create = vi
    .spyOn(URL, "createObjectURL")
    .mockImplementation(() => `blob:t3code://app/paint-${++createdCount}`);
  using _revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

  const makePaintDoc = () => {
    const contentWindow = Object.assign(new EventTarget(), {
      focus: () => events.push("focus"),
      print: () => {
        events.push("print");
        contentWindow.dispatchEvent(new Event("beforeprint"));
        contentWindow.dispatchEvent(new Event("afterprint"));
      },
    }) as unknown as Window;
    const fakeFrame = Object.assign(new EventTarget(), {
      srcdoc: "",
      tabIndex: 0,
      contentWindow,
      contentDocument: { images: [] },
      setAttribute: () => {},
      remove: () => events.push("remove"),
    });
    const fakeDoc = {
      defaultView: {
        requestAnimationFrame: (cb: FrameRequestCallback) => {
          events.push("raf");
          rafQueue.push(cb);
          return ++nextRafId;
        },
        cancelAnimationFrame: () => {},
      },
      body: {
        appendChild: () => {
          queueMicrotask(() => fakeFrame.dispatchEvent(new Event("load")));
        },
      },
      createElement: () => fakeFrame,
    } as unknown as Document;
    return fakeDoc;
  };

  const job = printSheetsInHost(
    makePaintDoc(),
    "MixedDoc",
    { widthPt: 612, heightPt: 792 },
    [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    {
      coordinator,
      onBeforePrintDialog: () => events.push("close-preparing"),
    },
  );
  await flushMicrotasks();

  // Preparing closed and first rAF queued; print() must NOT have fired yet.
  expect(events).toEqual(["close-preparing", "raf"]);
  rafQueue.shift()!(16);
  expect(events).toEqual(["close-preparing", "raf", "raf"]);
  rafQueue.shift()!(32);
  await job;
  expect(events).toEqual(["close-preparing", "raf", "raf", "focus", "print", "remove"]);

  // Switching tabs during the paint frames aborts cleanly without opening the print dialog.
  events.length = 0;
  let visible = true;
  const switched = printSheetsInHost(
    makePaintDoc(),
    "Switched",
    { widthPt: 612, heightPt: 792 },
    [{ widthPt: 612, heightPt: 792, turned: false, png: letterPng }],
    {
      coordinator,
      isVisible: () => visible,
      onBeforePrintDialog: () => events.push("close-preparing"),
    },
  );
  await flushMicrotasks();
  visible = false;
  rafQueue.shift()!(48);
  rafQueue.shift()!(64);
  await expect(switched).rejects.toMatchObject({ reason: "tab-switched" });
  expect(events).not.toContain("print");
});
