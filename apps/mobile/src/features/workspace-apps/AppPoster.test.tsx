import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  ActivityIndicator: (props: { readonly size?: string }) => (
    <i data-testid="spinner" data-size={props.size} />
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div> },
  ReduceMotion: { System: "system" },
  runOnJS: (fn: unknown) => fn,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value, set: vi.fn() }),
  withTiming: vi.fn(),
}));
vi.mock("./AppGlyph", () => ({ AppGlyph: () => <b data-testid="glyph" /> }));
vi.mock("./warmRuntime", () => ({
  workspaceAppSnapshots: { subscribe: () => () => {}, get: () => null },
}));

import { AppPoster } from "./AppPoster";

describe("AppPoster", () => {
  it("shows a small spinner under the icon while an app has no snapshot", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => {
      root.render(<AppPoster uri={null} icon="mail" ready={false} />);
    });
    expect(host.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="spinner"]')?.getAttribute("data-size")).toBe("small");
    await act(async () => root.unmount());
  });
});
