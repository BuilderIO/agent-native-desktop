import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import type { CDPSession, Page } from "playwright-core";

import * as ServerConfig from "../config.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewCapture from "./PreviewCapture.ts";
import * as PreviewCaptureBrowser from "./PreviewCaptureBrowser.ts";
import * as PreviewScreenshotStore from "./PreviewScreenshotStore.ts";

const urls = [
  ["http://localhost:3000/path?x=1", true],
  ["https://LOCALHOST/", true],
  ["http://127.0.0.1:5000", true],
  ["https://[::1]:3000/", true],
  ["http://[0:0:0:0:0:0:0:1]/", true],
  ["https://app.localhost/", true],
  ["http://a.b.localhost:4000/", true],
  ["http://localhost./", false],
  ["http://notlocalhost/", false],
  ["http://localhost.example.com/", false],
  ["http://127.0.0.1.nip.io/", false],
  ["http://192.168.1.2/", false],
  ["http://10.0.0.1/", false],
  ["http://172.16.0.1/", false],
  ["http://169.254.169.254/", false],
  ["http://0.0.0.0/", false],
  ["http://127.0.0.2/", false],
  ["http://[::ffff:127.0.0.1]/", false],
  ["http://[::]/", false],
  ["https://example.com/", false],
  ["http://localhost@example.com/", false],
  ["http://user:password@localhost/", false],
  ["file:///etc/passwd", false],
  ["data:text/html,hello", false],
  ["chrome://settings", false],
  ["javascript:alert(1)", false],
  ["ftp://localhost/", false],
  ["//localhost/", false],
  ["not a url", false],
] as const;

it.each(urls)("restricts capture targets: %s", (url, allowed) => {
  expect(PreviewCapture.isLoopbackCaptureUrl(url)).toBe(allowed);
});

const makeHarness = Effect.fn("test.makeCaptureHarness")(function* (
  options: {
    installed?: boolean;
    redirects?: ReadonlyArray<string>;
    finalUrl?: string;
    pending?: Deferred.Deferred<void>;
    contentSize?: { width: number; height: number };
    png?: string;
    screenshotError?: Error;
  } = {},
) {
  const started = yield* Deferred.make<void>();
  const commands: Array<{ method: string; params: unknown }> = [];
  const profiles: Array<{ closed: boolean }> = [];
  const saved: Array<{ threadId: string; url: string; data: Uint8Array }> = [];
  let paused: ((event: { requestId: string; request: { url: string } }) => void) | undefined;
  let currentUrl = "about:blank";
  const page = {
    goto: async (url: string) => {
      currentUrl = url;
      for (const redirect of [url, ...(options.redirects ?? [])]) {
        paused?.({ requestId: redirect, request: { url: redirect } });
        if (commands.at(-1)?.method === "Fetch.failRequest")
          throw new Error("net::ERR_BLOCKED_BY_CLIENT");
        currentUrl = redirect;
      }
      currentUrl = options.finalUrl ?? currentUrl;
    },
    url: () => currentUrl,
    close: async () => {},
  } as unknown as Page;
  const cdp = {
    on: (_event: string, callback: typeof paused) => {
      paused = callback;
    },
    send: async (method: string, params: unknown) => {
      commands.push({ method, params });
      if (method === "Page.getLayoutMetrics")
        return { cssContentSize: options.contentSize ?? { width: 1280, height: 800 } };
      if (method === "Page.captureScreenshot") {
        if (options.screenshotError) throw options.screenshotError;
        return { data: options.png ?? Buffer.from("png").toString("base64") };
      }
      return {};
    },
  } as unknown as CDPSession;
  const captureLayer = PreviewCapture.layer.pipe(
    Layer.provide(
      Layer.succeed(PreviewBrowser.PreviewBrowser, {
        installed: Effect.succeed(
          options.installed === false ? Option.none() : Option.some("/managed/chrome"),
        ),
        executable: Effect.die("Capture must never download Chrome"),
      }),
    ),
    Layer.provide(
      Layer.succeed(PreviewCaptureBrowser.PreviewCaptureBrowser, {
        open: Effect.fn("test.openCaptureBrowser")(function* () {
          const profile = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const profile = { closed: false };
              profiles.push(profile);
              return profile;
            }),
            (profile) =>
              Effect.sync(() => {
                profile.closed = true;
              }),
          );
          expect(profile.closed).toBe(false);
          yield* Deferred.succeed(started, undefined);
          if (options.pending) yield* Deferred.await(options.pending);
          return { page, cdp };
        }),
      }),
    ),
    Layer.provide(
      Layer.succeed(PreviewScreenshotStore.PreviewScreenshotStore, {
        save: (threadId, url, data) =>
          Effect.sync(() => {
            saved.push({ threadId, url, data });
            return `/artifacts/thread/capture-${saved.length}.png`;
          }),
      }),
    ),
  );
  const context = yield* Layer.build(captureLayer);
  return {
    capture: Context.get(context, PreviewCapture.PreviewCapture),
    commands,
    profiles,
    saved,
    started,
  };
});

it.effect.each(urls.filter(([, allowed]) => !allowed).map(([url]) => url))(
  "rejects unsafe redirects before continuing: %s",
  (url) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness({
          redirects: ["http://app.localhost/", url, "http://localhost/"],
        });
        const error = yield* h.capture
          .capture("thread", { url: "http://localhost/" })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ reason: "url" });
        expect(
          h.commands
            .filter((command) => command.method === "Fetch.continueRequest")
            .map((command) => command.params),
        ).not.toContainEqual({ requestId: url });
        expect(h.saved).toEqual([]);
        expect(h.profiles).toEqual([{ closed: true }]);
      }),
    ),
);

it.effect("captures allowed redirects with a bounded clip and a fresh profile each time", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness({
        redirects: ["https://app.localhost/", "http://[::1]:3000/"],
        contentSize: { width: 1400, height: 2000 },
      });
      const input = { url: "http://localhost/", fullPage: true };
      const first = yield* h.capture.capture("thread", input);
      const second = yield* h.capture.capture("thread", input);
      expect(first.url).toBe("http://[::1]:3000/");
      expect(first.screenshotPath).not.toBe(second.screenshotPath);
      expect(h.profiles).toEqual([{ closed: true }, { closed: true }]);
      expect(h.saved[0]?.data).toEqual(new Uint8Array(Buffer.from("png")));
      expect(h.commands).toContainEqual({
        method: "Page.captureScreenshot",
        params: {
          format: "png",
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: 1400, height: 2000, scale: 1 },
        },
      });
    }),
  ),
);

it.effect("refuses a final URL outside loopback", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness({ finalUrl: "data:text/html,unexpected" });
      expect(
        yield* h.capture.capture("thread", { url: "http://localhost/" }).pipe(Effect.flip),
      ).toMatchObject({ reason: "url" });
      expect(h.saved).toEqual([]);
    }),
  ),
);

it.effect("explains missing Chrome without invoking the installer or opening a browser", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness({ installed: false });
      const error = yield* h.capture
        .capture("thread", { url: "http://localhost/" })
        .pipe(Effect.flip);
      expect(error.message).toContain("t3 browser setup");
      expect(h.profiles).toEqual([]);
    }),
  ),
);

it.effect(
  "bounds capture time, refuses concurrent captures and releases the profile and thread slot",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pending = yield* Deferred.make<void>();
        const h = yield* makeHarness({ pending });
        const input = { url: "http://localhost/" };
        const first = yield* h.capture.capture("thread", input).pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(h.started);
        expect(yield* h.capture.capture("thread", input).pipe(Effect.flip)).toMatchObject({
          reason: "busy",
        });
        yield* TestClock.adjust("20 seconds");
        expect(yield* Fiber.join(first)).toMatchObject({ reason: "timeout" });
        expect(h.profiles).toEqual([{ closed: true }]);
        yield* Deferred.succeed(pending, undefined);
        yield* h.capture.capture("thread", input);
        expect(h.profiles).toEqual([{ closed: true }, { closed: true }]);
      }),
    ),
);

it.effect.each([
  { contentSize: { width: 4096, height: 4096 } },
  { png: "A".repeat(Math.ceil((16 * 1024 * 1024) / 3) * 4 + 4) },
  { screenshotError: new Error("capture failed") },
])("closes the browser without saving invalid captures: %j", (options) =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness(options);
      yield* h.capture
        .capture("thread", { url: "http://localhost/", fullPage: true })
        .pipe(Effect.flip);
      expect(h.saved).toEqual([]);
      expect(h.profiles).toEqual([{ closed: true }]);
    }),
  ),
);

it.effect("saves only inside each thread's artifact directory even with hostile IDs and URLs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const store = yield* PreviewScreenshotStore.PreviewScreenshotStore;
    const paths = [];
    for (const thread of ["../../escape", "/tmp/absolute", "..\\escape", ".", "thread", "THREAD"]) {
      const first = yield* store.save(
        thread,
        "http://localhost/../../escape.png",
        new Uint8Array([1, 2, 3]),
      );
      const second = yield* store.save(thread, "file:///etc/passwd", new Uint8Array([4]));
      const relative = path.relative(config.browserArtifactsDir, first);
      expect(relative.split(path.sep)).toHaveLength(2);
      expect(relative).not.toContain("..");
      expect(path.dirname(first)).toBe(path.dirname(second));
      expect(first).not.toBe(second);
      expect(Array.from(yield* fs.readFile(first))).toEqual([1, 2, 3]);
      paths.push(path.dirname(first));
    }
    expect(new Set(paths).size).toBe(paths.length);
    const target = paths[0]!;
    const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-capture-outside-" });
    yield* fs.remove(target, { recursive: true });
    yield* fs.symlink(outside, target);
    yield* store.save("../../escape", "http://localhost/", new Uint8Array([1])).pipe(Effect.flip);
    expect(yield* fs.readDirectory(outside)).toEqual([]);
  }).pipe(
    Effect.provide(
      PreviewScreenshotStore.layer.pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-capture-save-test-" }),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  ),
);

it("bounds optional viewport dimensions at the tool boundary", () => {
  const decode = Schema.decodeUnknownExit(PreviewCapture.PreviewCaptureInput);
  for (const width of [0, 199, 4097, 1.5]) {
    expect(decode({ url: "http://localhost/", width })._tag).toBe("Failure");
  }
});
