// @effect-diagnostics nodeBuiltinImport:off - Playwright must resolve from disk in Node SEA builds.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as NodeModule from "node:module";
import type { CDPSession, Page } from "playwright-core";

export class PreviewCaptureError extends Schema.TaggedError<PreviewCaptureError>()(
  "PreviewCaptureError",
  {
    reason: Schema.Literals(["url", "missing-browser", "timeout", "busy", "size", "browser"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "url":
        return "Preview capture requires an HTTP(S) loopback URL (localhost, *.localhost, 127.0.0.1 or [::1]); every navigation and redirect must stay on loopback.";
      case "missing-browser":
        return "T3's managed Chrome is not installed. Open a T3 preview tab to install it; `t3 browser setup` handles Linux host prerequisites. Capture never downloads Chrome.";
      case "timeout":
        return "Preview capture exceeded its 20-second limit.";
      case "busy":
        return "A preview capture is already running for this thread.";
      case "size":
        return "Preview capture exceeds the image limit (4096 pixels per side, 8 million pixels, 16 MiB PNG). Use a smaller viewport or disable fullPage.";
      case "browser":
        return "T3's managed Chrome could not capture the page.";
    }
  }
}

export class PreviewCaptureBrowser extends Context.Service<
  PreviewCaptureBrowser,
  {
    readonly open: (
      executable: string,
      viewport: { width: number; height: number },
    ) => Effect.Effect<{ page: Page; cdp: CDPSession }, PreviewCaptureError, Scope.Scope>;
  }
>()("t3/preview/PreviewCaptureBrowser") {}

const requirePlaywright = NodeModule.createRequire(import.meta.url);

export const layer = Layer.sync(PreviewCaptureBrowser, () =>
  PreviewCaptureBrowser.of({
    open: Effect.fn("PreviewCaptureBrowser.open")(function* (executablePath, viewport) {
      const { chromium } = requirePlaywright("playwright-core") as typeof import("playwright-core");
      // launchServer owns a fresh temporary profile; kill waits for exit and removes that profile.
      const server = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            chromium.launchServer({
              executablePath,
              host: "127.0.0.1",
              headless: true,
              chromiumSandbox: true,
              timeout: 20_000,
              proxy: { server: "direct://" },
              args: [
                "--block-new-web-contents",
                "--host-resolver-rules=MAP *.localhost 127.0.0.1,MAP localhost 127.0.0.1",
              ],
            }),
          catch: (cause) =>
            new PreviewCaptureError({
              reason:
                cause instanceof Error && cause.name === "TimeoutError" ? "timeout" : "browser",
              cause,
            }),
        }),
        (server) => Effect.promise(() => server.kill()),
      );
      return yield* Effect.tryPromise({
        try: async () => {
          const browser = await chromium.connect(server.wsEndpoint(), { timeout: 20_000 });
          const context = await browser.newContext({
            viewport,
            deviceScaleFactor: 1,
            serviceWorkers: "block",
            acceptDownloads: false,
          });
          const page = await context.newPage();
          const cdp = await context.newCDPSession(page);
          return { page, cdp };
        },
        catch: (cause) => new PreviewCaptureError({ reason: "browser", cause }),
      });
    }),
  }),
);
