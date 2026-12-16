import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { BlenderDetailMods, BlenderSurface } from "./BlenderSurface";

const source = vi.hoisted(() => vi.fn());
const publishAppSelection = vi.hoisted(() => vi.fn());
const deliver = vi.hoisted(() => vi.fn(async () => true));
const workspaceAppAssistantMentions = vi.hoisted(() => vi.fn());
const subscribeWorkspaceAppAssistantMentions = vi.hoisted(() => vi.fn(() => () => {}));

const confirm = vi.hoisted(() => vi.fn());
const rememberNativeInstall = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));
vi.mock("./library", () => ({ rememberNativeInstall, pendingAppSetup: () => undefined }));
vi.mock("@agent-native/shell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agent-native/shell")>();
  return {
    ...actual,
    publishAppSelection,
    workspaceAppAssistantMentions,
    subscribeWorkspaceAppAssistantMentions,
  };
});

const baseStatus = {
  supported: true,
  installed: true,
  source: "managed" as const,
  appPath: "/tmp/blender/Blender.app",
  version: "5.3.1",
  verified: true,
  teamId: "68UA947AUU",
  modEnabled: false,
  modAvailable: true,
  modId: "agent-native-studio",
  modName: "Agent Native Bridge & Scene Comments",
  running: false,
  bridge: null,
};

function resetMocks() {
  source.mockReset();
  publishAppSelection.mockReset();
  deliver.mockReset();
  deliver.mockResolvedValue(true);
  workspaceAppAssistantMentions.mockReset();
  workspaceAppAssistantMentions.mockReturnValue({
    environmentId: "env-1",
    assistants: [{ handle: "claude", name: "Claude" }],
    deliver,
  });
}

it("shows verified Blender and opt-in Get card while keeping live controls hidden until connected", async () => {
  resetMocks();
  source.mockResolvedValue({ blender: baseStatus });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BlenderSurface />
      <BlenderDetailMods />
    </GTProvider>,
  );

  await expect.element(screen.getByRole("heading", { name: "Mods" })).toBeVisible();
  await expect.element(screen.getByText("Bridge idle")).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Verified/)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Launch Blender" })).toBeVisible();
  await expect.element(screen.getByText(/temporarily paused/i)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/safety verification/i)).not.toBeInTheDocument();
  await expect.element(screen.getByText("Paused")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("switch", { name: "Send to assistant" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("switch", { name: "Share selection with chat" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Studio" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Revert" })).not.toBeInTheDocument();
});

it("keeps selection sharing and Send to assistant off by default when connected and enables explicitly", async () => {
  resetMocks();
  const optInStatus = {
    ...baseStatus,
    modAvailable: true,
    modEnabled: true,
    running: true,
    bridge: {
      ok: true,
      blenderVersion: "5.3.1",
      modId: "agent-native-studio",
      modVersion: "1.0.4",
      scene: "Scene",
      activeObject: "Cube",
      selectedObjects: ["Cube"],
      objectCount: 3,
      selection: {
        id: "object:Cube",
        title: "Cube",
        documentId: "unsaved:Scene",
        kind: "object" as const,
        metadata: { scene: "Scene", objectType: "MESH", vertexCount: 8 },
      },
      threads: [],
      assistants: [{ handle: "claude", name: "Claude" }],
      pendingMentionCount: 0,
    },
  };

  source.mockImplementation(async (req: { action: string; blenderAction?: string }) => {
    if (req.action === "blenderStatus") return { blender: optInStatus };
    if (req.action === "blenderAction" && req.blenderAction === "create_thread") {
      return {
        blenderResult: {
          ok: true,
          thread: { id: "t1", scope: "object", target: "Cube", messages: [] },
          mention: null,
        },
      };
    }
    return { blenderResult: { ok: true, mentions: [] } };
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BlenderSurface />
    </GTProvider>,
  );

  await expect.element(screen.getByText("Object: Cube")).toBeVisible();
  const shareSwitch = screen.getByRole("switch", { name: "Share selection with chat" });
  const sendSwitch = screen.getByRole("switch", { name: "Send to assistant" });
  await expect.element(shareSwitch).not.toBeChecked();
  await expect.element(sendSwitch).not.toBeChecked();

  // Nothing published until Share selection is visibly toggled on.
  expect(publishAppSelection).toHaveBeenLastCalledWith(
    "editor:blender",
    "blender",
    "Blender",
    null,
  );
  await shareSwitch.click();
  await expect.element(shareSwitch).toBeChecked();
  expect(publishAppSelection).toHaveBeenLastCalledWith(
    "editor:blender",
    "blender",
    "Blender",
    expect.objectContaining({ id: "object:Cube", title: "Cube", kind: "object" }),
  );

  // Local-only post when Send to assistant is unchecked.
  const input = screen.getByPlaceholder("Comment on Cube…");
  await input.fill("Check silhouette from low angle");
  await screen.getByRole("button", { name: "Save local comment" }).click();
  expect(source).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "blenderAction",
      blenderAction: "create_thread",
      blenderParams: expect.objectContaining({
        scope: "object",
        text: "Check silhouette from low angle",
        sendToAssistant: false,
      }),
    }),
  );
  expect(deliver).not.toHaveBeenCalled();

  // Picking an @assistant visibly flips Send to assistant ON before posting.
  await screen.getByRole("button", { name: "@Claude" }).click();
  await expect.element(sendSwitch).toBeChecked();
  await expect.element(screen.getByRole("button", { name: "Send to @Claude" })).toBeVisible();
});

it("shows the Blender mod as one Store card with Get and no paused copy", async () => {
  resetMocks();
  source.mockResolvedValue({ blender: baseStatus });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BlenderDetailMods />
    </GTProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Get Agent Native Bridge & Scene Comments" }))
    .toBeVisible();
  await expect.element(screen.getByText("Paused")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
});

it("installs Blender from Get, remembers it, enables the mod, and disables on Remove", async () => {
  resetMocks();
  confirm.mockReset();
  rememberNativeInstall.mockReset();
  const calls: string[] = [];
  let enabled = false;
  const missing = { ...baseStatus, installed: false, modAvailable: true, version: null };
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    calls.push(req.action);
    if (req.action === "blenderInstall") return { blender: { ...baseStatus, modAvailable: true } };
    if (req.action === "blenderSetMod") enabled = req.enabled === true;
    return {
      blender: { ...missing, installed: calls.includes("blenderInstall"), modEnabled: enabled },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BlenderDetailMods />
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get Agent Native Bridge & Scene Comments" });
  await expect.element(screen.getByText("Installs Blender first")).toBeVisible();
  await get.click();
  const remove = screen.getByRole("button", {
    name: "Remove Agent Native Bridge & Scene Comments",
  });
  await expect.element(remove).toBeEnabled();
  expect(calls).toEqual(["blenderStatus", "blenderInstall", "blenderSetMod"]);
  expect(rememberNativeInstall).toHaveBeenCalledWith("blender", "5.3.1");

  await remove.click();
  await expect
    .element(screen.getByRole("button", { name: "Get Agent Native Bridge & Scene Comments" }))
    .toBeVisible();
  expect(calls).toEqual(["blenderStatus", "blenderInstall", "blenderSetMod", "blenderSetMod"]);
});
