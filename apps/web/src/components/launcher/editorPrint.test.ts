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
  let cancelCallback: (() => void) | undefined;
  let readyCancelCallback: (() => void) | undefined;
  let progressOpened = 0;
  let progressClosed = 0;
  let markedReadyOnReturn = 0;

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
        markReadyOnReturn: (onCancelPending) => {
          markedReadyOnReturn++;
          readyCancelCallback = onCancelPending;
        },
        resumePreparing: (onCancelResumed) => {
          cancelCallback = onCancelResumed;
        },
        close: () => {
          progressClosed++;
        },
      };
    },
  };

  return {
    notifier,
    failures,
    progressUpdates,
    triggerCancel: () => cancelCallback?.(),
    triggerReadyCancel: () => readyCancelCallback?.(),
    counts: () => ({ progressOpened, progressClosed, markedReadyOnReturn }),
  };
}

async function flushMicrotasks() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

it("allows printing only for WordCraft, GridCraft, and PdfCraft", () => {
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

  // Single sheet over the per-page pixel limit (6,000 x 6,000 = 36 MP > 25 MP) is rejected.
  const oversizePage = makePngHeader(6_000, 6_000);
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

  // Multi-page job exceeding the whole-job decoded pixel budget (25 * 25 MP = 625 MP > 512 MP).
  const maxSheet = makePngHeader(5_000, 5_000);
  expect(
    parsePrintMessage("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Many",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: Array.from({ length: 25 }, () => ({
        widthPt: 612,
        heightPt: 792,
        turned: false,
        png: maxSheet.buffer.slice(0),
      })),
    }),
  ).toEqual({ ok: false, reason: "image-too-large", jobId: undefined });
});

it("validates print payloads strictly by editor, magic bytes, and bounds", () => {
  expect(
    parsePrintMessage("wordcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      jobId: 1,
      title: "Report\u0007",
      bytes: pdfHeader,
    }),
  ).toMatchObject({ ok: true, jobId: 1, request: { kind: "pdf", title: "Report" } });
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

it("does not replace a running print when print() returns early and cleans up even if afterprint never fires", async () => {
  vi.useFakeTimers();
  try {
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
        print: () => events.push("print"),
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
      { coordinator, afterPrintTimeoutMs: 5_000 },
    );
    await flushMicrotasks();

    // print() returned early without afterprint: frame is still live and a second print is refused.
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

    // Even if afterprint never arrives, the settle timer cleans up and releases printing.
    await vi.advanceTimersByTimeAsync(5_000);
    await firstPromise;
    expect(events).toEqual(["decode", "focus", "print", "remove"]);
    expect(revoked).toEqual(["blob:t3code://app/sheet-1"]);
    expect(coordinator.activePrint).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("shows plain notices on errors, blocks unprompted print loops, and enforces cooldown/burst limits", async () => {
  const host = Object.assign(new EventTarget(), { document: {} as Document }) as unknown as Window;
  const guestMessages: unknown[] = [];
  const guest = {
    postMessage: (msg: unknown) => guestMessages.push(msg),
  } as unknown as Window;
  const frame = { contentWindow: guest } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = false;
  const coordinator = createPrintCoordinator();
  const { notifier, failures } = createTestNotifier();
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

  // Unprompted prints without user click/keypress are blocked (and duplicate loop toasts throttled).
  send({ kind: "pdf", jobId: 4, title: "Loop1", bytes: pdfHeader });
  send({ kind: "pdf", jobId: 5, title: "Loop2", bytes: pdfHeader });
  expect(printSheets).not.toHaveBeenCalled();
  expect(failures.map((f) => f.reason)).toEqual(["empty", "damaged", "not-activated"]);

  // With user activation, print #1 and immediate print #2 succeed; print #3 inside burst window is blocked.
  userActivated = true;
  send({ kind: "pdf", jobId: 6, title: "Doc1", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  nowMs += 200;
  send({ kind: "pdf", jobId: 8, title: "Doc2", bytes: pdfHeader });
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);

  nowMs += 5_000;
  send({ kind: "pdf", jobId: 9, title: "Doc3", bytes: pdfHeader });
  expect(printSheets).toHaveBeenCalledTimes(2);
  expect(failures.at(-1)?.reason).toBe("rate-limited");

  handle.disconnect();
});

it("shows progress with Cancel, frees printing when an app closes, and handles switching tabs", async () => {
  vi.useFakeTimers();
  try {
    const host = Object.assign(new EventTarget(), {
      document: {} as Document,
    }) as unknown as Window;
    const wcGuestMessages: unknown[] = [];
    const wcGuest = { postMessage: (m: unknown) => wcGuestMessages.push(m) } as unknown as Window;
    const gcGuest = { postMessage: vi.fn() } as unknown as Window;
    const wcFrame = { contentWindow: wcGuest } as unknown as HTMLIFrameElement;
    const gcFrame = { contentWindow: gcGuest } as unknown as HTMLIFrameElement;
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
    sendFrom(wcGuest, wcOrigin, 1);
    await flushMicrotasks();
    expect(wcUi.progressUpdates).toHaveLength(2);

    sendFrom(gcGuest, gcOrigin, 10);
    expect(gcUi.failures.map((f) => f.reason)).toEqual(["busy"]);

    // 2. User clicks Cancel on WordCraft's progress toast -> aborts job without an error toast.
    wcUi.triggerCancel();
    await flushMicrotasks();
    expect(wcPrint).not.toHaveBeenCalled();
    expect(wcUi.failures).toEqual([]);
    expect(wcGuestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 1 });

    // 3. Switch tabs while preparing: keep finished job and open print dialog on return.
    nowMs += 5_000;
    deferred = Promise.withResolvers();
    sendFrom(wcGuest, wcOrigin, 2);
    await flushMicrotasks();
    wcVisible = false;
    deferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
    await flushMicrotasks();

    expect(wcPrint).not.toHaveBeenCalled();
    expect(wcUi.counts().markedReadyOnReturn).toBe(1);
    expect(coordinator.activeController).toBeUndefined();

    // Returning to WordCraft opens the prepared print dialog immediately.
    wcVisible = true;
    wcHandle.onVisible();
    await flushMicrotasks();
    expect(wcPrint).toHaveBeenCalledTimes(1);
    expect(wcGuestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 2 });

    // 3b. If the user does not return before the waiting job expires, discard and tell them.
    nowMs += 5_000;
    deferred = Promise.withResolvers();
    sendFrom(wcGuest, wcOrigin, 22);
    await flushMicrotasks();
    wcVisible = false;
    deferred.resolve({ paper: { widthPt: 612, heightPt: 792 }, sheets: [fakeSheet] });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wcUi.failures.map((f) => f.reason)).toContain("tab-switched");
    expect(wcGuestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 22 });

    // 4. Closing WordCraft while a job is preparing immediately frees printing for GridCraft.
    wcVisible = true;
    nowMs += 35_000;
    deferred = Promise.withResolvers();
    sendFrom(wcGuest, wcOrigin, 3);
    await flushMicrotasks();
    wcHandle.disconnect();
    await flushMicrotasks();

    nowMs += 5_000;
    sendFrom(gcGuest, gcOrigin, 11);
    await flushMicrotasks();
    expect(gcPrint).toHaveBeenCalledTimes(1);

    gcHandle.disconnect();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a captured print gesture across slow >5s exports and notifies if hidden during the delay", async () => {
  const host = Object.assign(new EventTarget(), { document: {} as Document }) as unknown as Window;
  const guestMessages: unknown[] = [];
  const guest = { postMessage: (msg: unknown) => guestMessages.push(msg) } as unknown as Window;
  const frame = { contentWindow: guest } as unknown as HTMLIFrameElement;
  const origin = "t3code://pdfcraft.artcraft.invalid";

  let nowMs = 10_000;
  let userActivated = false;
  let visible = true;
  const coordinator = createPrintCoordinator();
  const { notifier, failures } = createTestNotifier();
  const printSheets = vi.fn(async () => {});

  const handle = connectEditorPrint(host, frame, "pdfcraft", origin, () => visible, {
    printSheets,
    coordinator,
    notifier,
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

  // Forged gesture without real user activation must be ignored.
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
  expect(failures.map((f) => f.reason)).toEqual(["not-activated"]);

  // Real click/Cmd+P at t=0 followed by a 5.6s export after transient activation expires.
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

  // Switching away during a 5.6s export must show tab-switched notice instead of dropping silently.
  nowMs += 1_000;
  userActivated = true;
  host.dispatchEvent(new Event("keydown"));
  visible = false;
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
  expect(failures.at(-1)?.reason).toBe("tab-switched");
  expect(guestMessages).toContainEqual({ channel: "artcraft:print:done", jobId: 3 });

  handle.disconnect();
});

it("rebinds Cancel to the resumed job after switching away and returning to a ready print", async () => {
  const host = Object.assign(new EventTarget(), { document: {} as Document }) as unknown as Window;
  const guestMessages: unknown[] = [];
  const guest = { postMessage: (msg: unknown) => guestMessages.push(msg) } as unknown as Window;
  const frame = { contentWindow: guest } as unknown as HTMLIFrameElement;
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
  expect(ui.counts().markedReadyOnReturn).toBe(1);

  // Return to tab, then press Cancel while the print frame is still loading.
  visible = true;
  handle.onVisible();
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
  const host = Object.assign(new EventTarget(), { document: {} as Document }) as unknown as Window;
  const wcGuest = { postMessage: vi.fn() } as unknown as Window;
  const gcGuest = { postMessage: vi.fn() } as unknown as Window;
  const wcFrame = { contentWindow: wcGuest } as unknown as HTMLIFrameElement;
  const gcFrame = { contentWindow: gcGuest } as unknown as HTMLIFrameElement;
  const wcOrigin = "t3code://wordcraft.artcraft.invalid";
  const gcOrigin = "t3code://gridcraft.artcraft.invalid";

  let nowMs = 10_000;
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
    hasUserActivation: () => true,
  });
  const gcHandle = connectEditorPrint(host, gcFrame, "gridcraft", gcOrigin, () => true, {
    renderPdf,
    printSheets,
    coordinator,
    notifier: gcUi.notifier,
    now: () => nowMs,
    hasUserActivation: () => true,
  });

  const send = (source: Window, origin: string, jobId: number) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source,
        origin,
        data: { channel: "artcraft:print", kind: "pdf", jobId, title: "Doc", bytes: pdfHeader },
      }),
    );

  send(wcGuest, wcOrigin, 1);
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(1);

  // Immediately reprint in another app (50ms later) and in the same app (100ms later).
  nowMs += 50;
  send(gcGuest, gcOrigin, 2);
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(2);

  nowMs += 50;
  send(wcGuest, wcOrigin, 3);
  await flushMicrotasks();
  expect(printSheets).toHaveBeenCalledTimes(3);
  expect(wcUi.failures).toEqual([]);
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
