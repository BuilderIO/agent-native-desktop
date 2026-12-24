import { expect, it, vi } from "vite-plus/test";
import {
  buildPrintDocumentHtml,
  connectEditorPrint,
  isPrintableEditor,
  parsePrintRequest,
  planPdfPrintDpi,
  printSheetsInHost,
  type PrintableSheet,
} from "./editorPrint";

const pdfHeader = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]).buffer;
const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).buffer;

it("allows printing only for WordCraft, GridCraft, and PdfCraft", () => {
  expect(["wordcraft", "gridcraft", "pdfcraft"].map(isPrintableEditor)).toEqual([true, true, true]);
  expect(
    ["deckcraft", "figcraft", "photocraft", "excalidraw", "opendesign"].map(isPrintableEditor),
  ).toEqual([false, false, false, false, false]);
});

it("validates print payloads strictly by editor, magic bytes, and bounds", () => {
  expect(
    parsePrintRequest("wordcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "Report\u0007",
      bytes: pdfHeader,
    }),
  ).toMatchObject({ kind: "pdf", title: "Report" });
  expect(
    parsePrintRequest("gridcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "Budget",
      bytes: pdfHeader,
    }),
  ).toMatchObject({ kind: "pdf", title: "Budget" });

  // PdfCraft only uses PNG sheets; WordCraft/GridCraft only use PDFs; other apps get neither.
  expect(
    parsePrintRequest("pdfcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: pdfHeader,
    }),
  ).toBeUndefined();
  expect(
    parsePrintRequest("deckcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: pdfHeader,
    }),
  ).toBeUndefined();
  expect(
    parsePrintRequest("wordcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "x",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: pngHeader }],
    }),
  ).toBeUndefined();

  // Bad magic bytes, empty arrays, and out-of-range dimensions are rejected.
  expect(
    parsePrintRequest("wordcraft", {
      channel: "artcraft:print",
      kind: "pdf",
      title: "x",
      bytes: new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]).buffer,
    }),
  ).toBeUndefined();
  expect(
    parsePrintRequest("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Doc",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: pngHeader }],
    }),
  ).toMatchObject({ kind: "sheets", title: "Doc", paper: { widthPt: 612, heightPt: 792 } });
  expect(
    parsePrintRequest("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Doc",
      paperWidthPt: Number.NaN,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: pngHeader }],
    }),
  ).toBeUndefined();
  expect(
    parsePrintRequest("pdfcraft", {
      channel: "artcraft:print",
      kind: "sheets",
      title: "Doc",
      paperWidthPt: 612,
      paperHeightPt: 792,
      sheets: [{ widthPt: 612, heightPt: 792, turned: false, png: pdfHeader }],
    }),
  ).toBeUndefined();
});

it("builds locked-down print HTML with strict CSP, escaped title, and correct page orientation", () => {
  const html = buildPrintDocumentHtml(
    'Q4 <script>alert(1)</script> "Report"',
    { widthPt: 612, heightPt: 792 },
    [
      { widthPt: 612, heightPt: 792, turned: false, url: "blob:t3code://app/1" },
      { widthPt: 792, heightPt: 612, turned: true, url: "blob:t3code://app/2" },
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
  expect(html).toContain("@page s0{size:595.28pt 841.89pt;margin:0}");
  expect(html).toContain('<div class="turned"><img alt="" src="blob:t3code://app/2"></div>');
  expect(html).toContain(
    '<div class="s0"><img alt="" style="width:595.28pt;height:841.89pt" src="blob:t3code://app/3"></div>',
  );

  // Square pages must stay upright instead of rotating.
  const square = buildPrintDocumentHtml("Square", { widthPt: 600, heightPt: 600 }, [
    { widthPt: 600, heightPt: 600, turned: false, url: "blob:t3code://app/sq" },
  ]);
  expect(square).not.toContain('class="turned"');

  // Non-blob URLs are rejected.
  expect(() =>
    buildPrintDocumentHtml("Bad", { widthPt: 612, heightPt: 792 }, [
      { widthPt: 612, heightPt: 792, turned: false, url: "https://evil.example/a.png" },
    ]),
  ).toThrow();
});

it("caps PDF render DPI within canvas limits", () => {
  const [letterDpi, hugeDpi] = planPdfPrintDpi([
    { widthPt: 612, heightPt: 792 },
    { widthPt: 36 * 72, heightPt: 48 * 72 },
  ]);
  expect(letterDpi!).toBeGreaterThan(280);
  expect(letterDpi!).toBeLessThanOrEqual(300);
  expect(hugeDpi!).toBeGreaterThanOrEqual(72);
  expect(hugeDpi!).toBeLessThan(100);
});

it("enforces source, origin, visibility, and single-flight locking on print messages", async () => {
  const host = Object.assign(new EventTarget(), { document: {} as Document }) as unknown as Window;
  const guest = {} as Window;
  const frame = { contentWindow: guest } as unknown as HTMLIFrameElement;
  const origin = "t3code://wordcraft.artcraft.invalid";

  let visible = false;
  const deferred = Promise.withResolvers<void>();
  const fakeSheet: PrintableSheet = {
    widthPt: 612,
    heightPt: 792,
    turned: false,
    png: new Uint8Array(pngHeader),
  };
  const renderPdf = vi.fn(async () => ({
    paper: { widthPt: 612, heightPt: 792 },
    sheets: [fakeSheet],
  }));
  const printSheets = vi.fn(async () => {
    await deferred.promise;
  });

  const disconnect = connectEditorPrint(host, frame, "wordcraft", origin, () => visible, {
    renderPdf,
    printSheets,
  });

  const send = (overrides: Record<string, unknown> = {}) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel: "artcraft:print", kind: "pdf", title: "Doc", bytes: pdfHeader },
        ...overrides,
      }),
    );

  // Hidden tab, wrong origin, wrong source are all ignored.
  send();
  visible = true;
  send({ origin: "t3code://gridcraft.artcraft.invalid" });
  send({ source: {} });
  await Promise.resolve();
  expect(renderPdf).not.toHaveBeenCalled();

  // Valid visible print starts; concurrent spam is ignored while in flight.
  send();
  send();
  await vi.waitFor(() => expect(printSheets).toHaveBeenCalledTimes(1));
  expect(renderPdf).toHaveBeenCalledTimes(1);

  deferred.resolve();
  for (let index = 0; index < 20; index++) await Promise.resolve();

  // After completion, another print can start.
  send();
  await vi.waitFor(() => expect(printSheets).toHaveBeenCalledTimes(2));

  disconnect();
  send();
  for (let index = 0; index < 20; index++) await Promise.resolve();
  expect(printSheets).toHaveBeenCalledTimes(2);
});

it("creates a locked-down host print iframe, awaits image decode, focuses before print, and revokes blob URLs on afterprint", async () => {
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

  const contentWindow = Object.assign(new EventTarget(), {
    focus: () => events.push("focus"),
    print: () => events.push("print"),
  }) as unknown as Window;
  const fakeImg = {
    decode: async () => {
      events.push("decode");
    },
  };
  let removed = false;
  const fakeFrame = Object.assign(new EventTarget(), {
    srcdoc: "",
    tabIndex: 0,
    contentWindow,
    contentDocument: { images: [fakeImg] },
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    remove: () => {
      removed = true;
      events.push("remove");
    },
  });
  const fakeDoc = {
    body: {
      appendChild: (node: unknown) => {
        expect(node).toBe(fakeFrame);
        queueMicrotask(() => fakeFrame.dispatchEvent(new Event("load")));
      },
    },
    createElement: (tag: string) => {
      expect(tag).toBe("iframe");
      return fakeFrame;
    },
  } as unknown as Document;

  await printSheetsInHost(fakeDoc, "Quarterly <Report>", { widthPt: 612, heightPt: 792 }, [
    { widthPt: 612, heightPt: 792, turned: false, png: new Uint8Array(pngHeader) },
  ]);

  expect(attributes.get("sandbox")).toBe("allow-same-origin allow-modals");
  expect(fakeFrame.srcdoc).toContain(
    "default-src 'none'; img-src blob:; style-src 'unsafe-inline'",
  );
  expect(attributes.get("sandbox")).toBe("allow-same-origin allow-modals");
  expect(fakeFrame.srcdoc).toContain("blob:t3code://app/sheet-1");
  expect(events).toEqual(["decode", "focus", "print"]);
  expect(removed).toBe(false);
  expect(revoked).toEqual([]);

  contentWindow.dispatchEvent(new Event("afterprint"));
  expect(removed).toBe(true);
  expect(revoked).toEqual(["blob:t3code://app/sheet-1"]);
});
