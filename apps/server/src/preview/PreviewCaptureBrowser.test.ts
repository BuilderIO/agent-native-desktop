import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserServer,
  type Page,
} from "playwright-core";
import { vi } from "vite-plus/test";

import * as PreviewCaptureBrowser from "./PreviewCaptureBrowser.ts";

it.effect.each([false, true])(
  "kills its owned browser on scope exit, including connection failure (%s)",
  (failConnect) =>
    Effect.gen(function* () {
      const kill = vi.fn(async () => {});
      const server = { wsEndpoint: () => "ws://owned-capture", kill } as unknown as BrowserServer;
      const context = {
        newPage: async () => ({}) as Page,
        newCDPSession: async () => ({}),
      } as unknown as BrowserContext;
      const browser = { newContext: vi.fn(async () => context) } as unknown as Browser;
      using launch = vi.spyOn(chromium, "launchServer").mockResolvedValue(server);
      using connect = vi.spyOn(chromium, "connect").mockImplementation(async () => {
        if (failConnect) throw new Error("connection failed");
        return browser;
      });
      const service = yield* PreviewCaptureBrowser.PreviewCaptureBrowser;
      const result = yield* service
        .open("/managed/chrome", { width: 1280, height: 800 })
        .pipe(Effect.scoped, Effect.result);
      expect(result._tag).toBe(failConnect ? "Failure" : "Success");
      expect(kill).toHaveBeenCalledOnce();
      expect(launch.mock.calls[0]?.[0]).toMatchObject({
        executablePath: "/managed/chrome",
        headless: true,
        chromiumSandbox: true,
        timeout: 20_000,
      });
      expect(launch.mock.calls[0]?.[0]).not.toHaveProperty("userDataDir");
      expect(launch.mock.calls[0]?.[0]).not.toHaveProperty("proxy");
      expect(launch.mock.calls[0]?.[0]?.args).toContain("--no-proxy-server");
      expect(connect).toHaveBeenCalledWith("ws://owned-capture", { timeout: 20_000 });
    }).pipe(Effect.provide(PreviewCaptureBrowser.layer)),
);
