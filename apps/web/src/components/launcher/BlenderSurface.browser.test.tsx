import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { BlenderDetailMods, BlenderSurface } from "./BlenderSurface";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({ hasT3: true, source }));

const baseStatus = {
  supported: true,
  installed: true,
  source: "managed" as const,
  appPath: "/tmp/blender/Blender.app",
  version: "5.3.1",
  verified: true,
  teamId: "68UA947AUU",
  modEnabled: false,
  modId: "agent-native-studio",
  modName: "Agent Native Bridge & Scene Comments",
  running: false,
  bridge: null,
};

it("keeps Apply, Revert, and mod toggle unreachable while preserving verified Blender launch", async () => {
  source.mockResolvedValue({ blender: baseStatus });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BlenderSurface />
      <BlenderDetailMods />
    </GTProvider>,
  );

  await expect.element(screen.getByText("Official 5.3.1 · Verified")).toBeVisible();
  await expect.element(screen.getByText("Native Blender mod temporarily paused")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Launch Blender" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Apply Studio Showcase" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Revert changes" }))
    .not.toBeInTheDocument();
});
