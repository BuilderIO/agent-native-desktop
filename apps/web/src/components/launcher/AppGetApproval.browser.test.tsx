import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { AppGet } from "./AppGet";
import { setGetStage } from "./getProgress";
import type { ReviewedMods } from "./useReviewedMods";

const source = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn(), askModJobAgent: vi.fn() }));

function view() {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <AppGet
        app={{ id: "excalidraw", name: "Excalidraw" } as ArtcraftApp}
        reviewed={{ items: [] } as unknown as ReviewedMods}
        installed={false}
        actionLabel="Get"
        busyAppId="excalidraw"
      />
    </GTProvider>
  );
}

it("lets the card cancel a setup approval nobody can see, and only then", async () => {
  await using screen = await render(view());
  expect(screen.getByRole("button", { name: /^Cancel/ }).query()).toBeNull();
  await act(() => setGetStage("excalidraw", "approval"));
  try {
    await screen.getByRole("button", { name: "Cancel Excalidraw" }).click();
    expect(source).toHaveBeenCalledExactlyOnceWith({ action: "cancelApproval", id: "excalidraw" });
  } finally {
    await act(() => setGetStage("excalidraw", null));
  }
});
