import { source } from "./sourceClient";

export interface BlenderSelection {
  readonly id: string;
  readonly title: string;
  readonly documentId: string;
  readonly kind: "object" | "scene";
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface BlenderAssistant {
  readonly handle: string;
  readonly name: string;
}

export interface BlenderThreadMessage {
  readonly id: string;
  readonly author: string;
  readonly role: "user" | "assistant";
  readonly body: string;
  readonly status?: string;
  readonly deliveryId?: string;
  readonly assistantName?: string;
  readonly assistantHandle?: string;
  readonly createdAt?: number;
}

export interface BlenderCommentThread {
  readonly id: string;
  readonly scope: "object" | "scene";
  readonly target?: string | null;
  readonly targetType?: string;
  readonly markerObject?: string;
  readonly location?: readonly number[];
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly messages: readonly BlenderThreadMessage[];
}

export interface BlenderPendingMention {
  readonly deliveryId: string;
  readonly threadId: string;
  readonly sceneName?: string;
  readonly handle: string;
  readonly assistantName: string;
  readonly source: string;
  readonly label: string;
  readonly prompt: string;
  readonly selection?: BlenderSelection;
  readonly createdAt?: number;
}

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
  readonly selection?: BlenderSelection;
  readonly studioApplied?: boolean;
  readonly commentCount?: number;
  readonly threadCount?: number;
  readonly threads?: readonly BlenderCommentThread[];
  readonly assistants?: readonly BlenderAssistant[];
  readonly pendingMentionCount?: number;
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
  readonly modAvailable?: boolean;
  readonly modId: string;
  readonly modName: string;
  readonly running: boolean;
  readonly bridge: BlenderBridgeContext | null;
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
  if (!reply.blender) throw new Error("Missing Blender mod result.");
  return reply.blender;
}

export async function blenderAction(
  action: string,
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const reply = await source({
    action: "blenderAction",
    blenderAction: action,
    ...(params ? { blenderParams: params } : {}),
  });
  if (!reply.blenderResult) throw new Error("Missing Blender action result.");
  return reply.blenderResult;
}
