import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { GetProgressText, setGetStage } from "./getProgress";

type Push = (app: string, stage: string | null, startedAt: number) => void;
const STARTED_AT = Date.UTC(2026, 2, 18, 9);

/** A desktop bridge for one test: the stage listener it was given, and a clean store on dispose. */
function desktop() {
  const bridge: { push?: Push | undefined } = {};
  const stub = stubGlobal("launcherPackages", {
    onGetStage: (listener: Push) => {
      bridge.push = listener;
      return () => {
        bridge.push = undefined;
      };
    },
  });
  return {
    send: (app: string, stage: string | null) => bridge.push?.(app, stage, STARTED_AT),
    [Symbol.dispose]() {
      setGetStage("excalidraw", null);
      setGetStage("figcraft", null);
      stub[Symbol.dispose]();
    },
  };
}

function Banner({ timer = true }: { timer?: boolean }) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <p role="status">
        <GetProgressText app="excalidraw" name="Excalidraw" timer={timer} />
      </p>
    </GTProvider>
  );
}

it("moves through the real setup stages in plain words", async () => {
  using _clock = fakeTimers({ now: STARTED_AT });
  using bridge = desktop();
  await using screen = await render(<Banner />);
  const status = screen.getByRole("status");
  await expect.element(status).toHaveTextContent("Preparing Excalidraw…");
  for (const [stage, text] of [
    ["downloading", "Downloading Excalidraw…"],
    ["installing", "Installing dependencies for Excalidraw…"],
    ["building", "Building Excalidraw…"],
  ] as const) {
    await act(async () => bridge.send("excalidraw", stage));
    await expect.element(status).toHaveTextContent(text);
  }
  await act(async () => setGetStage("excalidraw", "opening"));
  await expect.element(status).toHaveTextContent("Opening Excalidraw…");
  await act(async () => bridge.send("excalidraw", null));
  await expect.element(status).toHaveTextContent("Preparing Excalidraw…");
});

it("keeps the latest stage for a Store that was closed while the setup ran", async () => {
  using _clock = fakeTimers({ now: STARTED_AT });
  using bridge = desktop();
  {
    await using screen = await render(<Banner />);
    await act(async () => bridge.send("excalidraw", "downloading"));
    await expect.element(screen.getByRole("status")).toHaveTextContent("Downloading Excalidraw…");
  }
  await act(async () => bridge.send("excalidraw", "building"));
  {
    await using screen = await render(<Banner />);
    await expect.element(screen.getByRole("status")).toHaveTextContent("Building Excalidraw…");
  }
  await act(async () => bridge.send("excalidraw", null));
  {
    await using screen = await render(<Banner />);
    await expect.element(screen.getByRole("status")).toHaveTextContent("Preparing Excalidraw…");
    await act(async () => bridge.send("excalidraw", "downloading"));
    await expect.element(screen.getByRole("status")).toHaveTextContent("Downloading Excalidraw…");
  }
});

it("ignores a stage for another app", async () => {
  using _clock = fakeTimers({ now: STARTED_AT });
  using bridge = desktop();
  await using screen = await render(<Banner />);
  await act(async () => bridge.send("figcraft", "building"));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Preparing Excalidraw…");
});

it("shows elapsed time only once the build runs past ten seconds", async () => {
  using _timers = fakeTimers({ now: STARTED_AT });
  using bridge = desktop();
  await using screen = await render(<Banner />);
  await act(async () => bridge.send("excalidraw", "building"));
  const text = () => screen.getByRole("status").element().textContent;
  await act(() => vi.advanceTimersByTime(9_000));
  expect(text()).toBe("Building Excalidraw…");
  await act(() => vi.advanceTimersByTime(3_000));
  expect(text()).toBe("Building Excalidraw…12s");
  await act(() => vi.advanceTimersByTime(63_000));
  expect(text()).toBe("Building Excalidraw…1m 15s");
});

it("keeps the screen reader label free of a ticking clock", async () => {
  using _timers = fakeTimers({ now: STARTED_AT });
  using bridge = desktop();
  await using screen = await render(<Banner timer={false} />);
  await act(async () => bridge.send("excalidraw", "building"));
  await act(() => vi.advanceTimersByTime(65_000));
  expect(screen.getByRole("status").element().textContent).toBe("Building Excalidraw…");
});
