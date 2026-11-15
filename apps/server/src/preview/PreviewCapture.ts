import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewCaptureBrowser from "./PreviewCaptureBrowser.ts";
import * as PreviewScreenshotStore from "./PreviewScreenshotStore.ts";

const { PreviewCaptureError } = PreviewCaptureBrowser;
const isCaptureError = Schema.is(PreviewCaptureError);

export const PreviewCaptureInput = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(4096)),
  width: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 4096 }))),
  height: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 4096 }))),
  fullPage: Schema.optional(Schema.Boolean),
});

export const isLoopbackCaptureUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      (url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "[::1]" ||
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+localhost$/i.test(url.hostname))
    );
  } catch {
    return false;
  }
};

export class PreviewCapture extends Context.Service<
  PreviewCapture,
  {
    readonly capture: (
      threadId: string,
      input: typeof PreviewCaptureInput.Type,
    ) => Effect.Effect<
      { url: string; screenshotPath: string },
      PreviewCaptureBrowser.PreviewCaptureError | PreviewScreenshotStore.PreviewScreenshotSaveError
    >;
  }
>()("t3/preview/PreviewCapture") {}

const make = Effect.gen(function* () {
  const browser = yield* PreviewBrowser.PreviewBrowser;
  const process = yield* PreviewCaptureBrowser.PreviewCaptureBrowser;
  const store = yield* PreviewScreenshotStore.PreviewScreenshotStore;
  const active = new Set<string>();

  const capture = Effect.fn("PreviewCapture.capture")(function* (
    threadId: string,
    input: typeof PreviewCaptureInput.Type,
  ) {
    if (!isLoopbackCaptureUrl(input.url)) return yield* new PreviewCaptureError({ reason: "url" });
    const viewport = { width: input.width ?? 1280, height: input.height ?? 800 };
    if (
      !Number.isInteger(viewport.width) ||
      !Number.isInteger(viewport.height) ||
      viewport.width < 200 ||
      viewport.height < 200 ||
      viewport.width > 4096 ||
      viewport.height > 4096 ||
      viewport.width * viewport.height > 8_000_000
    ) {
      return yield* new PreviewCaptureError({ reason: "size" });
    }
    return yield* Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.suspend(() => {
          if (active.has(threadId)) return Effect.fail(new PreviewCaptureError({ reason: "busy" }));
          active.add(threadId);
          return Effect.void;
        }),
        () =>
          Effect.sync(() => {
            active.delete(threadId);
          }),
      );
      const installed = yield* browser.installed;
      if (Option.isNone(installed))
        return yield* new PreviewCaptureError({ reason: "missing-browser" });
      const { page, cdp } = yield* process.open(installed.value, viewport);
      const result = yield* Effect.tryPromise({
        try: async () => {
          let blocked = false;
          let interceptionFailure: unknown;
          // Fetch pauses each redirect hop; Playwright route() only sees the first URL.
          cdp.on("Fetch.requestPaused", (event) => {
            const allowed = isLoopbackCaptureUrl(event.request.url);
            if (!allowed) blocked = true;
            void cdp
              .send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", {
                requestId: event.requestId,
                ...(!allowed ? { errorReason: "BlockedByClient" } : {}),
              })
              .catch((cause: unknown) => {
                interceptionFailure = cause;
                void page.close().catch(() => {});
              });
          });
          await cdp.send("Fetch.enable", {
            patterns: [{ resourceType: "Document", requestStage: "Request" }],
          });
          try {
            await page.goto(input.url, { waitUntil: "load", timeout: 20_000 });
            const url = page.url();
            if (blocked || !isLoopbackCaptureUrl(url))
              throw new PreviewCaptureError({ reason: "url" });
            const { cssContentSize } = await cdp.send("Page.getLayoutMetrics");
            const width = input.fullPage ? Math.ceil(cssContentSize.width) : viewport.width;
            const height = input.fullPage ? Math.ceil(cssContentSize.height) : viewport.height;
            if (
              width <= 0 ||
              height <= 0 ||
              width > 4096 ||
              height > 4096 ||
              width * height > 8_000_000
            )
              throw new PreviewCaptureError({ reason: "size" });
            const { data } = await cdp.send("Page.captureScreenshot", {
              format: "png",
              captureBeyondViewport: input.fullPage ?? false,
              clip: { x: 0, y: 0, width, height, scale: 1 },
            });
            if (blocked || !isLoopbackCaptureUrl(page.url()))
              throw new PreviewCaptureError({ reason: "url" });
            if (interceptionFailure) throw interceptionFailure;
            if (data.length > Math.ceil((16 * 1024 * 1024) / 3) * 4)
              throw new PreviewCaptureError({ reason: "size" });
            const png = new Uint8Array(Buffer.from(data, "base64"));
            if (png.byteLength > 16 * 1024 * 1024)
              throw new PreviewCaptureError({ reason: "size" });
            return { url, png };
          } catch (cause) {
            if (blocked) throw new PreviewCaptureError({ reason: "url" });
            throw cause;
          }
        },
        catch: (cause) =>
          isCaptureError(cause)
            ? cause
            : new PreviewCaptureError({
                reason:
                  cause instanceof Error && cause.name === "TimeoutError" ? "timeout" : "browser",
                cause,
              }),
      });
      const screenshotPath = yield* store.save(threadId, result.url, result.png);
      return { url: result.url, screenshotPath };
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail(new PreviewCaptureError({ reason: "timeout" })),
      }),
    );
  });
  return PreviewCapture.of({ capture });
});

export const layer = Layer.effect(PreviewCapture, make);
