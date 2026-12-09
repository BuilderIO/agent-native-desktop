import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useAppPageReveal } from "./appPageReveal";
import { setAppBackgroundColor } from "./appViewSurface";

const { withTiming } = vi.hoisted(() => ({ withTiming: vi.fn((value: number) => value) }));

vi.mock("react-native-reanimated", async () => {
  const { useState } = await import("react");
  return {
    Easing: { cubic: (value: number) => value ** 3, out: (easing: unknown) => easing },
    ReduceMotion: { System: "system" },
    useAnimatedStyle: (style: () => object) => style(),
    useSharedValue: (initial: number) =>
      useState(() => {
        let value = initial;
        return {
          get: () => value,
          set: (next: number) => {
            value = next;
          },
        };
      })[0],
    withTiming,
  };
});

const baseUrl = "https://workspace.example.com/mail";
const appearance = "dark";

function setup(evaluate: (script: string) => Promise<unknown>) {
  vi.useFakeTimers();
  withTiming.mockClear();
  setAppBackgroundColor(baseUrl, null, appearance);
  const reactEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  function Page(props: { readonly loaded: boolean; readonly shown: boolean }) {
    const { backgroundColor, fadeStyle } = useAppPageReveal({
      ...props,
      baseUrl,
      loadId: 1,
      appearance,
      evaluate,
    });
    return <div style={{ backgroundColor: backgroundColor ?? undefined, ...fadeStyle }} />;
  }
  return {
    async render(loaded: boolean, shown = true) {
      await act(async () => root.render(<Page loaded={loaded} shown={shown} />));
    },
    get backgroundColor() {
      return container.querySelector("div")?.style.backgroundColor;
    },
    get opacity() {
      return container.querySelector("div")?.style.opacity;
    },
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      vi.useRealTimers();
      setAppBackgroundColor(baseUrl, null, appearance);
      delete reactEnvironment.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

it("keeps a cold page hidden after load and first paint while its background is pending", async () => {
  const color = Promise.withResolvers<string>();
  await using page = setup(vi.fn().mockResolvedValueOnce(true).mockReturnValue(color.promise));

  setAppBackgroundColor(baseUrl, "rgb(12, 13, 14)", appearance);
  await page.render(false);
  expect(page.opacity).toBe("0");
  await page.render(true);
  expect(page.opacity).toBe("0");
  expect(withTiming).not.toHaveBeenCalled();
});

it("adopts the sampled background and fades in the page once it has painted", async () => {
  const color = Promise.withResolvers<string>();
  await using page = setup(vi.fn().mockResolvedValueOnce(true).mockReturnValue(color.promise));
  await page.render(true);

  await act(async () => color.resolve("rgb(38, 35, 33)"));

  await page.render(true);
  expect(page.backgroundColor).toBe("rgb(38, 35, 33)");
  expect(page.opacity).toBe("1");
  expect(withTiming).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ duration: 180 }));
});

it("shows a ready preloaded page at full opacity immediately", async () => {
  await using page = setup(
    vi.fn().mockResolvedValueOnce(true).mockResolvedValue("rgb(38, 35, 33)"),
  );

  await page.render(true, false);
  await page.render(true);

  expect(page.opacity).toBe("1");
  expect(withTiming).not.toHaveBeenCalled();
});

it("fades to the fallback surface after a completed load without a background response", async () => {
  const color = Promise.withResolvers<string>();
  await using page = setup(vi.fn().mockResolvedValueOnce(true).mockReturnValue(color.promise));
  await page.render(true);

  await act(async () => vi.advanceTimersByTimeAsync(2400));

  expect(withTiming).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ duration: 180 }));
  await page.render(true);
  expect(page.opacity).toBe("1");
  expect(page.backgroundColor).toBe("");
});
