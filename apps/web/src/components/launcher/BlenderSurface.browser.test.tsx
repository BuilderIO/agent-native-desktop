import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { BlenderSurface } from "./BlenderSurface";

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
  modEnabled: true,
  modId: "agent-native-studio",
  modName: "Agent Native Bridge & Scene Comments",
  running: true,
  bridge: {
    ok: true,
    blenderVersion: "5.3.1",
    activeObject: "Cube",
    selectedObjects: ["Cube"],
    objectCount: 3,
    studioApplied: false,
    commentCount: 0,
  },
};

it("renders official verified Blender status, applies studio showcase, renders preview, and reverts", async () => {
  let studioApplied = false;
  source.mockImplementation(async (req: { action: string; blenderAction?: string }) => {
    if (req.action === "blenderStatus") {
      return {
        blender: {
          ...baseStatus,
          bridge: {
            ...baseStatus.bridge,
            objectCount: studioApplied ? 8 : 3,
            studioApplied,
            commentCount: studioApplied ? 1 : 0,
          },
        },
      };
    }
    if (req.action === "blenderAction" && req.blenderAction === "apply_studio_showcase") {
      studioApplied = true;
      return { blenderResult: { ok: true, studioApplied: true } };
    }
    if (req.action === "blenderAction" && req.blenderAction === "revert_changes") {
      studioApplied = false;
      return { blenderResult: { ok: true, reverted: true } };
    }
    if (req.action === "blenderAction" && req.blenderAction === "render_preview") {
      return {
        blenderResult: {
          ok: true,
          dataUrl:
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
        },
      };
    }
    return { blender: baseStatus };
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BlenderSurface />
    </GTProvider>,
  );

  await expect.element(screen.getByText("Official 5.3.1 · Verified")).toBeVisible();
  await expect.element(screen.getByText("3 / 0")).toBeVisible();

  await screen.getByRole("button", { name: "Apply Studio Showcase" }).click();
  await expect.element(screen.getByText("8 / 1")).toBeVisible();
  await expect.element(screen.getByAltText("Blender viewport preview")).toBeVisible();

  await screen.getByRole("button", { name: "Revert changes" }).click();
  await expect.element(screen.getByText("3 / 0")).toBeVisible();
});
