import {
  registerAppCaptureTarget,
  registerWorkspaceAppAssistantMentions,
} from "@agent-native/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assistantDiscussionThreadPrefix } from "@t3tools/shared/alwaysOnPolicy";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { attachEditorBridge, grantSelectedChartRead } from "../launcher/editorBridge";
import { setEditor } from "../launcher/library";
import { WorkspaceAppAutomation } from "./WorkspaceAppAutomation";

const pending = vi.hoisted(() => ({ requests: undefined as unknown }));
const commands = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success", value: undefined })));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: commands,
}));
vi.mock("~/state/preview", () => ({
  previewEnvironment: {
    workspaceAppRequests: () => pending.requests,
    workspaceAppRespond: "respond",
  },
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

const environmentId = EnvironmentId.make("local");
const chat = assistantDiscussionThreadPrefix("posthog") + "a";

// The desktop side of the chart tool end to end: a guest page selects a chart and mentions an
// agent, the shell grants the chat the server opened, and the broker's `readSelection` request
// is answered by the real automation host.
it("answers a chart read for the mentioned chat from mention to guest navigation", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const guest = frame.contentWindow!;
  let port!: MessagePort;
  guest.postMessage = (_msg: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (ports?.[0] instanceof MessagePort) port = ports[0];
  };
  const clear = registerAppCaptureTarget({
    key: "editor:posthog",
    appId: "posthog",
    appName: "PostHog",
    token: "mounted",
    kind: "editor-frame",
    getElement: () => frame,
  });
  const stop = registerWorkspaceAppAssistantMentions({
    environmentId,
    editorsOnly: true,
    assistants: [],
    editorRecipients: [
      { name: "Local", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
    ],
    deliver: async (_app, key, mention) => {
      grantSelectedChartRead(key, chat, mention.deliveryId);
      return true;
    },
  });
  const detach = attachEditorBridge(
    guest,
    "posthog",
    "PostHog",
    location.protocol + "//posthog.artcraft.invalid/",
  )!;
  let requests = 0;
  const read = async (threadId: string) => {
    const requestId = "request-" + ++requests;
    pending.requests = Atom.make(
      AsyncResult.success({
        type: "request",
        connectionId: "connection",
        request: {
          requestId,
          threadId,
          input: { operation: "readSelection", app: "posthog" },
        },
      }),
    );
    await using _screen = await render(
      <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={null} />,
    );
    const call = await vi.waitFor(() => {
      const found = (commands.mock.calls as unknown as unknown[][]).find(
        ([, , payload]) =>
          (payload as { input?: { requestId?: string } } | undefined)?.input?.requestId ===
          requestId,
      );
      if (!found) throw new Error("No answer yet");
      return found[2] as { input: { ok: boolean; result: unknown } };
    });
    expect(call.input.ok).toBe(true);
    return call.input.result;
  };
  try {
    setEditor("posthog");
    port.postMessage({
      type: "selection",
      item: {
        id: "2",
        documentId: "7",
        title: "Weekly signups",
        kind: "insight",
        metadata: { interval: "week" },
      },
    });
    port.postMessage({
      type: "mention",
      id: 1,
      mention: {
        handle: "editor-pi",
        prompt: "Why?",
        source: "posthog:7:insight-2",
        deliveryId: "delivery",
      },
    });
    await vi.waitFor(async () =>
      expect(await read(chat)).toEqual({
        selected: true,
        title: "Weekly signups",
        kind: "insight",
        metadata: { interval: "week" },
      }),
    );
    expect(await read(assistantDiscussionThreadPrefix("posthog") + "b")).toEqual({
      selected: false,
    });
    expect(await read("thread-ordinary")).toEqual({ selected: false });

    // The guest's page hides or unmounts the chart: the next read sees nothing.
    port.postMessage({ type: "selection", item: null });
    await vi.waitFor(async () => expect(await read(chat)).toEqual({ selected: false }));
  } finally {
    detach();
    clear();
    stop();
    frame.remove();
    port.close();
    setEditor(null);
  }
});
