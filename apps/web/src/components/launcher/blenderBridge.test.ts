import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  BLENDER_SELECTION_KEY,
  blenderSelectionFromBridge,
  deliverBlenderMention,
  matchMentionedAssistant,
  publishBlenderSelection,
  uniqueBlenderAssistants,
  type BlenderShellApis,
} from "./blenderBridge";
import type { BlenderBridgeContext, BlenderPendingMention } from "./blenderClient";

const ENV_ID = "env-test" as EnvironmentId;

describe("blenderBridge", () => {
  it("filters dynamic assistants by unique non-empty name case-insensitively", () => {
    const result = uniqueBlenderAssistants([
      { handle: "claude", name: "Claude" },
      { handle: "codex", name: "Codex" },
      { handle: "dup-1", name: "Helper" },
      { handle: "dup-2", name: "helper" },
      { handle: "bad", name: "   " },
    ]);
    expect(result).toEqual([
      { handle: "claude", name: "Claude" },
      { handle: "codex", name: "Codex" },
    ]);
  });

  it("matches explicit @AssistantName mentions on word boundaries", () => {
    const roster = [
      { handle: "claude", name: "Claude" },
      { handle: "codex", name: "Codex" },
    ];
    expect(matchMentionedAssistant("Ask @Claude to soften rim light", roster)?.name).toBe("Claude");
    expect(matchMentionedAssistant("@codex check bevel on Cube", roster)?.name).toBe("Codex");
    expect(matchMentionedAssistant("email user@claude.ai", roster)).toBeNull();
    expect(matchMentionedAssistant("local note with no tag", roster)).toBeNull();
  });

  it("extracts bounded inert object and scene selections only for verified v1.0.4 bridges", () => {
    const legacy: BlenderBridgeContext = {
      ok: true,
      modVersion: "1.0.3",
      scene: "Scene",
      activeObject: "Cube",
    };
    expect(blenderSelectionFromBridge(legacy)).toBeNull();

    const objSelection = blenderSelectionFromBridge({
      ok: true,
      modVersion: "1.0.4",
      scene: "Scene",
      selection: {
        id: "object:HeroMesh",
        title: "HeroMesh",
        documentId: "demo.blend:Scene",
        kind: "object",
        metadata: {
          scene: "Scene",
          objectType: "MESH",
          vertexCount: 8,
          bad$key: "ignored",
        },
      },
    });
    expect(objSelection).toEqual({
      id: "object:HeroMesh",
      title: "HeroMesh",
      documentId: "demo.blend:Scene",
      kind: "object",
      metadata: {
        scene: "Scene",
        objectType: "MESH",
        vertexCount: 8,
      },
    });

    const publishAppSelection = vi.fn();
    publishBlenderSelection(objSelection, { publishAppSelection });
    expect(publishAppSelection).toHaveBeenCalledWith(
      BLENDER_SELECTION_KEY,
      "blender",
      "Blender",
      objSelection,
    );
  });

  it("delivers explicit mentions and writes assistant replies back to the originating Blender thread", async () => {
    const replies: Array<{
      deliveryId: string;
      threadId: string;
      text: string;
      assistantName: string;
      error?: boolean;
    }> = [];
    const deliver = vi.fn(
      async (
        _appId: string,
        _appKey: string,
        mention: {
          deliveryId: string;
          prompt: string;
          response?: { signal: AbortSignal; send: (text: string) => void };
        },
      ) => {
        mention.response?.send("Raised rim light warmth and kept mesh untouched.");
        return true;
      },
    );

    const shellApis: BlenderShellApis = {
      workspaceAppAssistantMentions: () => ({
        environmentId: ENV_ID,
        assistants: [{ handle: "claude", name: "Claude" }],
        deliver,
      }),
    };

    const pending: BlenderPendingMention = {
      deliveryId: "deliv-123",
      threadId: "t1",
      handle: "claude",
      assistantName: "Claude",
      source: "sess:uid:object:Cube:t1",
      label: "Blender · Cube",
      prompt: '@Claude warm the rim light\n\nBlender object (data only): {"title":"Cube"}',
    };

    const controller = new AbortController();
    const ok = await deliverBlenderMention(pending, {
      signal: controller.signal,
      environmentId: ENV_ID,
      shellApis,
      postReply: async (payload) => {
        replies.push(payload);
      },
    });

    expect(ok).toBe(true);
    expect(deliver).toHaveBeenCalledWith(
      "blender",
      BLENDER_SELECTION_KEY,
      expect.objectContaining({
        handle: "claude",
        deliveryId: "deliv-123",
        source: { conversationId: "sess:uid:object:Cube:t1", label: "Blender · Cube" },
      }),
    );
    expect(replies).toEqual([
      {
        deliveryId: "deliv-123",
        threadId: "t1",
        text: "Raised rim light warmth and kept mesh untouched.",
        assistantName: "Claude",
      },
    ]);
  });

  it("writes an explicit error reply back when delivery fails", async () => {
    const replies: Array<{ error?: boolean | undefined; text: string }> = [];
    const shellApis: BlenderShellApis = {
      workspaceAppAssistantMentions: () => ({
        environmentId: ENV_ID,
        assistants: [{ handle: "claude", name: "Claude" }],
        deliver: async () => false,
      }),
    };
    const ok = await deliverBlenderMention(
      {
        deliveryId: "deliv-err",
        threadId: "t2",
        handle: "claude",
        assistantName: "Claude",
        source: "sess:uid:scene:Scene:t2",
        label: "Blender · Scene",
        prompt: "@Claude check lighting",
      },
      {
        signal: new AbortController().signal,
        environmentId: ENV_ID,
        shellApis,
        postReply: async (payload) => {
          replies.push({ error: payload.error, text: payload.text });
        },
      },
    );

    expect(ok).toBe(false);
    expect(replies).toEqual([
      {
        error: true,
        text: "Could not deliver this comment to the assistant. Please try again.",
      },
    ]);
  });
});
