import "~/index.css";
import { registerAppCaptureTarget } from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EMPTY_DRAFT, type Draft } from "../customApps/ModTransfer";
import { ModPreviewCapture } from "./ModPreviewCapture";
import type { CaptureAppScreenResult } from "./appCapture";

const capture = vi.hoisted(() => ({
  bridge: true,
  result: null as unknown as CaptureAppScreenResult,
  calls: 0,
}));

vi.mock("./appCapture", () => ({
  hasAppCaptureBridge: () => capture.bridge,
  captureAppTarget: () => {
    capture.calls += 1;
    return Promise.resolve(capture.result);
  },
}));

function pngDataUrl() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#336699";
  ctx.fillRect(0, 0, 16, 16);
  return canvas.toDataURL("image/png");
}

function shot(token: string): CaptureAppScreenResult {
  return {
    ok: true,
    screen: {
      key: "editor:t3",
      token,
      appId: "t3",
      appName: "T3",
      url: "t3://view",
      dataUrl: pngDataUrl(),
      mimeType: "image/png",
      width: 16,
      height: 16,
      byteLength: 1,
      capturedAt: 1_700_000_000_000,
    },
  };
}

function register(token: string, kind: "t3-view" | "unsupported" = "t3-view") {
  capture.bridge = true;
  capture.calls = 0;
  const off = registerAppCaptureTarget({
    key: "editor:t3",
    appId: "t3",
    appName: "T3",
    kind,
    token,
    url: "t3://view",
    autoFallback: false,
    ...(kind === "unsupported"
      ? { unsupportedReason: "Move T3 back to this tab to capture." }
      : {}),
  });
  return { [Symbol.dispose]: off };
}

function Harness(props: { onChange: (next: Draft) => void; initial?: Draft }) {
  const [draft, setDraft] = useState<Draft>(props.initial ?? EMPTY_DRAFT);
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="w-[360px] p-4">
        <ModPreviewCapture
          draft={draft}
          disabled={false}
          onChange={(next) => {
            setDraft(next);
            props.onChange(next);
          }}
        />
      </div>
    </GTProvider>
  );
}

it("captures only on click and attaches nothing until the author chooses Use", async () => {
  using _target = register("a");
  capture.result = shot("a");
  const change = vi.fn();
  await using screen = await render(<Harness onChange={change} />);
  expect(capture.calls).toBe(0);
  await screen.getByRole("button", { name: "Capture preview" }).click();
  await expect.element(screen.getByRole("button", { name: "Use this screenshot" })).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Use this screenshot" }).click();
  await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(1));
  expect(change.mock.lastCall?.[0].screenshots).toHaveLength(1);
});

it("discarding a capture attaches nothing", async () => {
  using _target = register("a");
  capture.result = shot("a");
  const change = vi.fn();
  await using screen = await render(<Harness onChange={change} />);
  await screen.getByRole("button", { name: "Capture preview" }).click();
  await screen.getByRole("button", { name: "Discard" }).click();
  await expect.element(screen.getByRole("button", { name: "Capture preview" })).toBeVisible();
  expect(change).not.toHaveBeenCalled();
});

it("will not use a capture once T3 has moved on", async () => {
  using first = register("a");
  capture.result = shot("a");
  await using screen = await render(<Harness onChange={vi.fn()} />);
  await screen.getByRole("button", { name: "Capture preview" }).click();
  first[Symbol.dispose]();
  using _second = register("b");
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("T3 changed since this was captured. Retake it before using it.");
  await expect.element(screen.getByRole("button", { name: "Use this screenshot" })).toBeDisabled();
});

it("says so and points to the file picker when the view is occluded", async () => {
  using _target = register("a");
  capture.result = {
    ok: false,
    code: "occluded",
    message: "Something is covering T3.",
  };
  const change = vi.fn();
  await using screen = await render(<Harness onChange={change} />);
  await screen.getByRole("button", { name: "Capture preview" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Something is covering T3. Add a picture with the file picker instead.");
  expect(change).not.toHaveBeenCalled();
});

it("disables capture with a reason when T3 is in another window or there is no bridge", async () => {
  using _target = register("a", "unsupported");
  await using screen = await render(<Harness onChange={vi.fn()} />);
  await expect.element(screen.getByRole("button", { name: "Capture preview" })).toBeDisabled();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "Move T3 back to this tab to capture. Add a picture with the file picker instead.",
    );
  expect(capture.calls).toBe(0);
});

it("hides itself at the screenshot cap", async () => {
  using _target = register("a");
  const full: Draft = {
    ...EMPTY_DRAFT,
    screenshots: [
      "data:image/png;base64,AA",
      "data:image/png;base64,AB",
      "data:image/png;base64,AC",
    ],
  };
  await using screen = await render(<Harness onChange={vi.fn()} initial={full} />);
  await expect
    .element(screen.getByRole("button", { name: "Capture preview" }))
    .not.toBeInTheDocument();
});
