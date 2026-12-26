import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import {
  editorPrintScript,
  PRINT_CHANNEL,
  PRINT_DONE_CHANNEL,
  PRINT_EDITORS,
  PRINT_GESTURE_CHANNEL,
} from "./EditorPrintGuest.ts";

const desktopOrigin = "t3code://app";

async function flushMicrotasks() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function runGuest(id: string, framed = true, perfNow?: () => number) {
  const posted: Array<{ message: unknown; targetOrigin: string; transfer: unknown }> = [];
  const nativeSrcCalls: string[] = [];
  const nativeSrcdocCalls: string[] = [];
  const revoked: string[] = [];
  const afterPrintEvents: Event[] = [];
  let blobCount = 0;

  class FakeIframe {
    _src = "";
    _srcdoc = "";
    onload: (() => void) | null = null;
    removed = false;
    attributes = new Map<string, string>();
    capture = new EventTarget();
    bubble = new EventTarget();
    get src() {
      return this._src;
    }
    set src(value: string) {
      nativeSrcCalls.push(value);
      this._src = value;
    }
    get srcdoc() {
      return this._srcdoc;
    }
    set srcdoc(value: string) {
      nativeSrcdocCalls.push(value);
      this._srcdoc = value;
    }
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    }
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      capture = false,
    ) {
      (capture ? this.capture : this.bubble).addEventListener(type, listener);
    }
    attach() {
      const event = new Event("load");
      const stopped = vi.spyOn(event, "stopImmediatePropagation");
      this.capture.dispatchEvent(event);
      if (!stopped.mock.calls.length) this.bubble.dispatchEvent(event);
    }
    remove() {
      this.removed = true;
    }
  }

  class FakeDOMParser {
    parseFromString(html: string) {
      const titleMatch = /<title>([^<]*)<\/title>/i.exec(html);
      const styleMatch = /<style>([\s\S]*?)<\/style>/i.exec(html);
      const bodyMatch = /<body>([\s\S]*?)<\/body>/i.exec(html);
      const bodyHtml = bodyMatch?.[1] ?? "";
      const divRegex = /<div(?:\s+class="([^"]*)")?\s*>([\s\S]*?)<\/div>/gi;
      const children: Array<{
        tagName: string;
        classList: { contains: (cls: string) => boolean };
        querySelector: (selector: string) => {
          getAttribute: (name: string) => string | null;
          style: { width: string; height: string };
        } | null;
      }> = [];
      let match: RegExpExecArray | null;
      while ((match = divRegex.exec(bodyHtml))) {
        const cls = match[1] ?? "";
        const inner = match[2] ?? "";
        const imgMatch = /<img\b([^>]*)>/i.exec(inner);
        const attrs = imgMatch?.[1] ?? "";
        const src = /\bsrc="([^"]*)"/i.exec(attrs)?.[1] ?? null;
        const styleAttr = /\bstyle="([^"]*)"/i.exec(attrs)?.[1] ?? "";
        const width = /\bwidth\s*:\s*([^;"]+)/i.exec(styleAttr)?.[1] ?? "";
        const height = /\bheight\s*:\s*([^;"]+)/i.exec(styleAttr)?.[1] ?? "";
        children.push({
          tagName: "DIV",
          classList: { contains: (name) => cls.split(/\s+/).includes(name) },
          querySelector: (selector) =>
            selector === "img" && imgMatch
              ? {
                  getAttribute: (name) => (name === "src" ? src : null),
                  style: { width, height },
                }
              : null,
        });
      }
      return {
        title: titleMatch?.[1] ?? "",
        querySelector: (selector: string) =>
          selector === "style" && styleMatch ? { textContent: styleMatch[1] } : null,
        body: { children },
      };
    }
  }

  const parent = {
    postMessage: (message: unknown, targetOrigin: string, transfer: unknown) => {
      posted.push({ message, targetOrigin, transfer });
    },
  };
  const winTarget = new EventTarget();
  const win: Record<string, unknown> = {
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: (event: Event) => {
      if (event.type === "afterprint") afterPrintEvents.push(event);
      return winTarget.dispatchEvent(event);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    ...(perfNow ? { performance: { now: perfNow } } : {}),
  };
  win.parent = framed ? parent : win;

  const urlApi = {
    createObjectURL: () => `blob:t3code://${id}.artcraft.invalid/${++blobCount}`,
    revokeObjectURL: (url: string) => {
      revoked.push(url);
    },
  };

  const script = editorPrintScript(id, desktopOrigin);
  expect(script).not.toBe("");
  NodeVM.runInNewContext(script.replace(/^<script>|<\/script>$/g, ""), {
    window: win,
    document: { title: `${id} doc` },
    URL: urlApi,
    Blob,
    Event,
    HTMLIFrameElement: FakeIframe,
    DOMParser: FakeDOMParser,
    Promise,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });

  const deliverHostDone = (jobId: number, origin = desktopOrigin, source: unknown = parent) => {
    winTarget.dispatchEvent(
      Object.assign(new Event("message"), {
        source,
        origin,
        data: { channel: PRINT_DONE_CHANNEL, jobId },
      }),
    );
  };

  return {
    FakeIframe,
    urlApi: urlApi as unknown as {
      createObjectURL: (blob: Blob) => string;
      revokeObjectURL: (url: string) => void;
    },
    posted,
    nativeSrcCalls,
    nativeSrcdocCalls,
    revoked,
    afterPrintEvents,
    deliverHostDone,
    winTarget,
  };
}

it("injects only for the explicit list of WordCraft, GridCraft, and PdfCraft", () => {
  for (const id of PRINT_EDITORS) {
    expect(editorPrintScript(id, desktopOrigin)).toContain("<script>");
  }
  for (const other of [
    "deckcraft",
    "figcraft",
    "photocraft",
    "vectorcraft",
    "excalidraw",
    "opendesign",
    "presenton",
    "posthog",
    "notecraft",
    "mailcraft",
    "solidcraft",
  ]) {
    expect(editorPrintScript(other, desktopOrigin)).toBe("");
  }
});

it.each(["wordcraft", "gridcraft"] as const)(
  "intercepts %s application/pdf print iframes, notifies host with jobId, and fires afterprint when done",
  async (id) => {
    const {
      FakeIframe,
      urlApi,
      posted,
      nativeSrcCalls,
      revoked,
      afterPrintEvents,
      deliverHostDone,
    } = runGuest(id);
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const pdfUrl = urlApi.createObjectURL(new Blob([pdfBytes], { type: "application/pdf" }));
    const frame = new FakeIframe();
    frame.onload = vi.fn();

    // WordCraft assigns via Reflect.set; GridCraft uses iframe.src = url.
    expect(Reflect.set(frame, "src", pdfUrl)).toBe(true);
    await flushMicrotasks();

    expect(nativeSrcCalls).toEqual([]);
    expect(frame.removed).toBe(true);
    expect(frame.onload).toBeNull();
    expect(revoked).toContain(pdfUrl);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.targetOrigin).toBe(desktopOrigin);
    const msg = posted[0]!.message as {
      channel: string;
      kind: string;
      jobId: number;
      title: string;
      bytes: ArrayBuffer;
    };
    expect(msg.channel).toBe(PRINT_CHANNEL);
    expect(msg.kind).toBe("pdf");
    expect(msg.jobId).toBe(1);
    expect(msg.title).toBe(`${id} doc`);
    expect(Array.from(new Uint8Array(msg.bytes))).toEqual(Array.from(pdfBytes));
    expect(afterPrintEvents).toHaveLength(0);

    // Wrong origin or source cannot complete the job.
    deliverHostDone(msg.jobId, "https://evil.example");
    deliverHostDone(msg.jobId, desktopOrigin, {});
    expect(afterPrintEvents).toHaveLength(0);

    deliverHostDone(msg.jobId);
    expect(afterPrintEvents).toHaveLength(1);

    // Non-PDF iframe assignments pass through untouched.
    const otherFrame = new FakeIframe();
    otherFrame.src = "https://example.invalid/";
    expect(nativeSrcCalls).toEqual(["https://example.invalid/"]);
  },
);

it("reports empty, oversized, and unreadable PDF blobs to the host instead of failing silently", async () => {
  const { FakeIframe, urlApi, posted, revoked, deliverHostDone, afterPrintEvents } =
    runGuest("wordcraft");

  const emptyUrl = urlApi.createObjectURL(new Blob([], { type: "application/pdf" }));
  const f1 = new FakeIframe();
  f1.src = emptyUrl;
  await flushMicrotasks();
  expect(revoked).toContain(emptyUrl);
  expect(posted[0]!.message).toEqual({
    channel: PRINT_CHANNEL,
    kind: "error",
    jobId: 1,
    reason: "empty",
  });
  deliverHostDone(1);

  const hugeBlob = new Blob(["%PDF-"], { type: "application/pdf" });
  Object.defineProperty(hugeBlob, "size", { value: 65 * 1024 * 1024 });
  const hugeUrl = urlApi.createObjectURL(hugeBlob);
  const f2 = new FakeIframe();
  f2.src = hugeUrl;
  await flushMicrotasks();
  expect(revoked).toContain(hugeUrl);
  expect(posted[1]!.message).toEqual({
    channel: PRINT_CHANNEL,
    kind: "error",
    jobId: 2,
    reason: "too-large",
  });
  deliverHostDone(2);

  const failingBlob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
  failingBlob.arrayBuffer = () => Promise.reject(new Error("read error"));
  const failUrl = urlApi.createObjectURL(failingBlob);
  const f3 = new FakeIframe();
  f3.src = failUrl;
  await flushMicrotasks();
  expect(revoked).toContain(failUrl);
  expect(posted[2]!.message).toEqual({
    channel: PRINT_CHANNEL,
    kind: "error",
    jobId: 3,
    reason: "read-failed",
  });
  deliverHostDone(3);
  expect(afterPrintEvents).toHaveLength(3);
});

it("forwards user click/key gestures to Desktop and cleans up pending jobs on pagehide", async () => {
  const { FakeIframe, urlApi, posted, afterPrintEvents, winTarget } = runGuest("gridcraft");

  winTarget.dispatchEvent(new Event("keydown"));
  expect(posted).toHaveLength(1);
  expect(posted[0]!.message).toEqual({ channel: PRINT_GESTURE_CHANNEL });

  const pdfUrl = urlApi.createObjectURL(new Blob(["%PDF-1.7"], { type: "application/pdf" }));
  const frame = new FakeIframe();
  frame.src = pdfUrl;
  await flushMicrotasks();

  expect(posted).toHaveLength(2);
  expect(afterPrintEvents).toHaveLength(0);

  winTarget.dispatchEvent(new Event("pagehide"));
  expect(afterPrintEvents).toHaveLength(1);
  expect(frame.removed).toBe(true);
});

it("ignores bare modifier keys so Cmd followed by P 120ms later still reports a gesture", () => {
  let perfNow = 1_000;
  const { posted, winTarget } = runGuest("wordcraft", true, () => perfNow);
  winTarget.dispatchEvent(Object.assign(new Event("keydown"), { key: "Meta" }));
  expect(
    posted.filter((e) => (e.message as { channel?: string }).channel === PRINT_GESTURE_CHANNEL),
  ).toHaveLength(0);

  perfNow += 120;
  winTarget.dispatchEvent(Object.assign(new Event("keydown"), { key: "p", metaKey: true }));
  expect(
    posted.filter((e) => (e.message as { channel?: string }).channel === PRINT_GESTURE_CHANNEL),
  ).toHaveLength(1);
});

it("intercepts PdfCraft srcdoc sheet HTML, disarms load listeners, and posts PNG sheets", async () => {
  const { FakeIframe, urlApi, posted, nativeSrcdocCalls, afterPrintEvents, deliverHostDone } =
    runGuest("pdfcraft");
  const png1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const png2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2]);
  const png3 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 3]);
  const u1 = urlApi.createObjectURL(new Blob([png1], { type: "image/png" }));
  const u2 = urlApi.createObjectURL(new Blob([png2], { type: "image/png" }));
  const u3 = urlApi.createObjectURL(new Blob([png3], { type: "image/png" }));

  const html =
    `<!doctype html><html><head><title>PdfCraft</title><style>` +
    `html,body{margin:0}@page{size:612pt 792pt;margin:0}@page s0{size:595.28pt 841.89pt;margin:0}` +
    `</style></head><body>` +
    `<div><img alt="" style="width:612pt;height:792pt" src="${u1}"></div>` +
    `<div class="turned"><img alt="" src="${u2}"></div>` +
    `<div class="s0"><img alt="" style="width:595.28pt;height:841.89pt" src="${u3}"></div>` +
    `</body></html>`;

  const frame = new FakeIframe();
  const onLoad = vi.fn();
  frame.addEventListener("load", onLoad);
  frame.srcdoc = html;
  frame.attach();
  expect(onLoad).not.toHaveBeenCalled();
  await flushMicrotasks();

  expect(nativeSrcdocCalls).toEqual([]);
  expect(frame.removed).toBe(true);
  expect(posted).toHaveLength(1);
  expect(posted[0]!.targetOrigin).toBe(desktopOrigin);
  const msg = posted[0]!.message as {
    channel: string;
    kind: string;
    jobId: number;
    title: string;
    paperWidthPt: number;
    paperHeightPt: number;
    sheets: Array<{ widthPt: number; heightPt: number; turned: boolean; png: ArrayBuffer }>;
  };
  expect(msg.channel).toBe(PRINT_CHANNEL);
  expect(msg.kind).toBe("sheets");
  expect(msg.jobId).toBe(1);
  expect(msg.title).toBe("PdfCraft");
  expect(msg.paperWidthPt).toBe(612);
  expect(msg.paperHeightPt).toBe(792);
  expect(msg.sheets).toHaveLength(3);
  expect(msg.sheets[0]).toMatchObject({ widthPt: 612, heightPt: 792, turned: false });
  expect(msg.sheets[1]).toMatchObject({ widthPt: 792, heightPt: 612, turned: true });
  expect(msg.sheets[2]).toMatchObject({ widthPt: 595.28, heightPt: 841.89, turned: false });
  expect(Array.from(new Uint8Array(msg.sheets[0]!.png))).toEqual(Array.from(png1));
  expect(Array.from(new Uint8Array(msg.sheets[1]!.png))).toEqual(Array.from(png2));
  expect(Array.from(new Uint8Array(msg.sheets[2]!.png))).toEqual(Array.from(png3));

  deliverHostDone(msg.jobId);
  expect(afterPrintEvents).toHaveLength(1);

  // Unrelated srcdoc without tracked PNG blobs is not intercepted.
  const otherFrame = new FakeIframe();
  otherFrame.srcdoc = "<div>hello</div>";
  expect(nativeSrcdocCalls).toEqual(["<div>hello</div>"]);
});

it("reports oversized PdfCraft sheet jobs to the host instead of dropping them silently", async () => {
  const { FakeIframe, urlApi, posted, revoked, deliverHostDone } = runGuest("pdfcraft");
  const hugeSheet = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
  Object.defineProperty(hugeSheet, "size", { value: 260 * 1024 * 1024 });
  const u1 = urlApi.createObjectURL(hugeSheet);

  const frame = new FakeIframe();
  frame.srcdoc =
    `<!doctype html><html><head><style>@page{size:612pt 792pt;margin:0}</style></head>` +
    `<body><div><img style="width:612pt;height:792pt" src="${u1}"></div></body></html>`;
  await flushMicrotasks();

  expect(revoked).toContain(u1);
  expect(posted[0]!.message).toEqual({
    channel: PRINT_CHANNEL,
    kind: "error",
    jobId: 1,
    reason: "too-large",
  });
  deliverHostDone(1);
});

it("does nothing when running unframed", async () => {
  const { FakeIframe, urlApi, posted, nativeSrcCalls } = runGuest("wordcraft", false);
  const pdfUrl = urlApi.createObjectURL(new Blob(["%PDF-1.7"], { type: "application/pdf" }));
  const frame = new FakeIframe();
  frame.src = pdfUrl;
  await flushMicrotasks();
  expect(nativeSrcCalls).toEqual([pdfUrl]);
  expect(posted).toEqual([]);
});
