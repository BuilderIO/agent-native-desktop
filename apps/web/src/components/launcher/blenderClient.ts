import { source } from "./sourceClient";

export interface BlenderBridgeContext {
  readonly ok: boolean;
  readonly blenderVersion?: string;
  readonly modId?: string;
  readonly modVersion?: string;
  readonly scene?: string;
  readonly renderEngine?: string;
  readonly activeObject?: string | null;
  readonly selectedObjects?: readonly string[];
  readonly objectCount?: number;
  readonly studioApplied?: boolean;
  readonly commentCount?: number;
  readonly comments?: ReadonlyArray<{
    readonly id: string;
    readonly agent: string;
    readonly text: string;
    readonly target?: string | null;
    readonly markerObject?: string;
  }>;
}

export interface BlenderStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly modEnabled: boolean;
  readonly modId: string;
  readonly modName: string;
  readonly running: boolean;
  readonly bridge: BlenderBridgeContext | null;
}

export interface BlenderActionReply {
  readonly ok?: boolean;
  readonly dataUrl?: string;
  readonly path?: string;
  readonly bytes?: number;
  readonly studioApplied?: boolean;
  readonly reverted?: boolean;
  readonly context?: BlenderBridgeContext;
}

export async function blenderStatus(): Promise<BlenderStatus> {
  const reply = await source({ action: "blenderStatus" });
  if (!reply.blender) throw new Error("Missing Blender status.");
  return reply.blender;
}

export async function blenderInstall(): Promise<BlenderStatus> {
  const reply = await source({ action: "blenderInstall" });
  if (!reply.blender) throw new Error("Missing Blender install result.");
  return reply.blender;
}

export async function blenderLaunch(modEnabled?: boolean): Promise<BlenderStatus> {
  const reply = await source({
    action: "blenderLaunch",
    ...(modEnabled === undefined ? {} : { enabled: modEnabled }),
  });
  if (!reply.blender) throw new Error("Missing Blender launch result.");
  return reply.blender;
}

export async function blenderSetMod(enabled: boolean): Promise<BlenderStatus> {
  const reply = await source({ action: "blenderSetMod", enabled });
  if (!reply.blender) throw new Error("Missing Blender mod status.");
  return reply.blender;
}

export async function blenderAction(
  name:
    | "get_context"
    | "apply_studio_showcase"
    | "add_comment"
    | "revert_changes"
    | "render_preview",
  params?: Record<string, unknown>,
): Promise<BlenderActionReply> {
  const reply = await source({
    action: "blenderAction",
    blenderAction: name,
    ...(params ? { blenderParams: params } : {}),
  });
  return reply.blenderResult ?? {};
}
