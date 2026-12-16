import { EnvironmentId } from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render, stubGlobal } from "../../../test/render";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { startEditorFeature } from "./editorFeatureRequest";
import { setEditor } from "./library";
import type { SourceTurn } from "./requestedSourceEdit";
import { rememberSourceDraft, sourceBaseline } from "./sourceTurn";
import { SourceTurnStatus } from "./SourceTurnStatus";
import "~/index.css";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: true,
  source,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("~/state/queries", async (original) => ({
  ...(await original<typeof import("~/state/queries")>()),
  useTurnItemDetail: () => ({ isSuccess: false }),
}));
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
const app = "excalidraw";
const checkout = "/managed/excalidraw";
const patch = (file: string, line: string) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+${line}\n`;
const earlier = patch("earlier.ts", "earlier edit");
const added = patch("view.ts", "Share file");

async function sha(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function finished(messageId: string, threadId: string) {
  const run = { id: messageId, status: "completed", userMessageId: messageId, threadId };
  return {
    environmentId,
    run,
    projection: {
      thread: { id: threadId, runtimeMode: "auto", interactionMode: "default" },
      attempts: [{ runId: messageId, startedModes: { runtimeMode: "auto" } }],
      runs: [run],
      nodes: [],
      runtimeRequests: [],
      turnItems: [],
    },
  } as unknown as SourceTurn;
}

const status = (messageId: string, threadId: string) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <SourceTurnStatus
      workspace="/chat"
      messageId={messageId}
      completed
      settled
      pending={false}
      failed={false}
      turn={finished(messageId, threadId)}
    />
  </GTProvider>
);
const settle = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

// A managed checkout whose first editing chat was prepared clean. Saving clears its edits.
async function preparedChat() {
  const digests = new Map([["", ""]]);
  for (const text of [earlier, added, earlier + added]) digests.set(text, await sha(text));
  const host = { dirty: "", patches: [] as string[], hold: undefined as Promise<void> | undefined };
  source.mockReset().mockImplementation(async (input: Record<string, string>) => {
    if (input.action === "editorPrepare") return { workspace: checkout };
    if (input.workspace !== checkout) throw new Error("Unexpected workspace");
    if (input.action === "sourceDraft") return { draftDigest: digests.get(host.dirty) };
    if (input.action === "editorReview") return { patch: host.dirty };
    if (input.action === "editorApplyDraft") {
      if (input.reviewedPatch !== host.dirty) throw new Error("Stale patch");
      host.patches.push(input.reviewedPatch);
      host.dirty = "";
      await host.hold;
      return { applied: true };
    }
    throw new Error(`Unexpected ${input.action}`);
  });
  setEditor(app, true);
  const started = await startEditorFeature(
    { appId: app, prompt: "Change the Share button to read Share file" } as never,
    () => true,
    async (request) => {
      await rememberSourceDraft(request.workspace, "prepare", request.appId, request.baseline);
      return null as never;
    },
  );
  expect(started).toBe("started");
  return host;
}

async function applySource(visibleThreadId: string, threadId: string, requestId: string) {
  using _bridge = stubGlobal("desktopBridge", {});
  commands.mockClear();
  pending.requests = Atom.make(
    AsyncResult.success({
      type: "request",
      connectionId: "connection",
      request: { requestId, threadId, input: { operation: "applySource" } },
    }),
  );
  await using _view = await render(
    <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={visibleThreadId} />,
  );
  return vi.waitFor(() => {
    const calls = commands.mock.calls as unknown as unknown[][];
    const response = calls
      .map((call) => (call[2] as { input?: { requestId: string; result: unknown } })?.input)
      .find((input) => input?.requestId === requestId)?.result;
    if (!response) throw new Error("No response yet");
    return response as { applied: boolean };
  });
}

it.each(["tool", "completion"])(
  "keeps Review when the %s turn started on earlier unsaved edits",
  async (flow) => {
    const host = await preparedChat();
    try {
      host.dirty = earlier;
      await rememberSourceDraft("/chat", flow);
      expect(sourceBaseline(flow, app, checkout)?.digest).toBe(await sha(earlier));
      host.dirty = earlier + added;
      if (flow === "tool") {
        expect(await applySource("chat", "chat", flow)).toEqual({
          applied: false,
          reason: "changed",
        });
      } else {
        await using screen = await render(status(flow, "chat"));
        await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeVisible();
      }
      expect(host.patches).toEqual([]);
      expect(host.dirty).toBe(earlier + added);
    } finally {
      setEditor(null);
    }
  },
);

it.each(["tool", "completion"])(
  "does not reuse a prepared checkout in a second conversation (%s)",
  async (flow) => {
    const messageId = `second-${flow}`;
    const host = await preparedChat();
    try {
      setEditor(null);
      setEditor(app, true);
      await rememberSourceDraft("/other-chat", messageId);
      expect(sourceBaseline(messageId, app, checkout)).toBeNull();
      host.dirty = earlier;
      if (flow === "tool") {
        expect((await applySource("second", "second", messageId)).applied).toBe(false);
      } else {
        await using screen = await render(status(messageId, "second"));
        await settle(300);
        expect(screen.container.textContent).toBe("");
      }
      expect(host.patches).toEqual([]);
    } finally {
      setEditor(null);
    }
  },
);

it("builds a distinct follow-up edit after the running build instead of joining it", async () => {
  const host = await preparedChat();
  const saved = Promise.withResolvers<void>();
  try {
    host.hold = saved.promise;
    host.dirty = earlier;
    await using screen = await render(status("prepare", "chat"));
    await vi.waitFor(() => expect(host.patches).toEqual([earlier]));
    await rememberSourceDraft("/chat", "follow");
    expect(sourceBaseline("follow", app, checkout)?.digest).toBe("");
    host.dirty = added;
    await screen.rerender(status("follow", "chat"));
    await expect.element(screen.getByText("Building preview…")).toBeVisible();
    host.hold = undefined;
    saved.resolve();
    await expect.element(screen.getByText("Installed")).toBeVisible();
    expect(host.patches).toEqual([earlier, added]);
  } finally {
    saved.resolve();
    setEditor(null);
  }
});
