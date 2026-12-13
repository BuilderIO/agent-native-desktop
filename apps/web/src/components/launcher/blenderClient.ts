import { source } from "./sourceClient";

export interface BlenderStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly modEnabled: boolean;
  readonly modAvailable?: boolean;
  readonly modId: string;
  readonly modName: string;
  readonly running: boolean;
  readonly bridge: Record<string, unknown> | null;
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

export async function blenderLaunch(): Promise<BlenderStatus> {
  const reply = await source({ action: "blenderLaunch" });
  if (!reply.blender) throw new Error("Missing Blender launch result.");
  return reply.blender;
}
