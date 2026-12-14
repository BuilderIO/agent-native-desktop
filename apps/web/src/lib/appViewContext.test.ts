import { workspaceAppEntries } from "@agent-native/shell";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  appViewContextForSend,
  appViewContextFromDrop,
  resolveAppViewChipTarget,
} from "./appViewContext";

vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  effectiveWorkspaceAppMode: () => "panel",
  peekWorkspaceAppView: vi.fn(),
}));

it("attaches current hand edits to the next turn, only when changed and within a byte budget", async () => {
  const shell = await import("@agent-native/shell");
  const view = {
    appKey: "tasks",
    appId: "tasks",
    displayName: "Tasks",
    url: "https://app.test/tasks/issue/i1",
    title: "Task",
    selection: "",
    liveState: "Issue title: Review tonight",
    tabId: "tasks-guest-tab",
  };
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(view);
  // A dispatched send marks its pane state delivered; one that aborts first does not.
  const send = (...args: Parameters<typeof appViewContextForSend>) => {
    const context = appViewContextForSend(...args);
    context?.markDelivered();
    return context;
  };
  expect(appViewContextForSend("aborted", null, "abort-thread")?.record.payload).toHaveProperty(
    "livePaneState",
  );
  expect(send("retry", null, "abort-thread")?.record.payload).toHaveProperty("livePaneState");
  expect(send("after", null, "abort-thread")?.record.payload).not.toHaveProperty("livePaneState");
  // A dispatched send that then fails undoes its mark, so the next one carries the state again.
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({
    ...view,
    liveState: "Issue title: Failed",
  });
  appViewContextForSend("fails", null, "abort-thread")?.markDelivered()();
  expect(send("retry", null, "abort-thread")?.record.payload).toHaveProperty("livePaneState");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(view);
  // A send that relied on an earlier in-flight mark does not vouch for state it never carried.
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({
    ...view,
    liveState: "Issue title: Lean",
  });
  const carrying = appViewContextForSend("first", null, "lean-thread")!;
  const undoCarrying = carrying.markDelivered();
  const leaning = appViewContextForSend("second", null, "lean-thread")!;
  expect(leaning.record.payload).not.toHaveProperty("livePaneState");
  undoCarrying();
  leaning.markDelivered();
  expect(send("third", null, "lean-thread")?.record.payload).toHaveProperty("livePaneState");
  // Two overlapping sends that both fail leave neither state marked, in either undo order.
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({ ...view, liveState: "Issue title: One" });
  const undoOne = appViewContextForSend("one", null, "overlap-thread")!.markDelivered();
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({ ...view, liveState: "Issue title: Two" });
  const undoTwo = appViewContextForSend("two", null, "overlap-thread")!.markDelivered();
  undoOne();
  undoTwo();
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({ ...view, liveState: "Issue title: One" });
  expect(send("again", null, "overlap-thread")?.record.payload).toHaveProperty("livePaneState");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(view);
  const first = send("what's the task called now?", null, "test-thread");
  expect(first?.record.payload).toMatchObject({
    livePaneState: expect.stringContaining("Review tonight"),
    tabId: "tasks-guest-tab",
  });
  const same = await send("and now?", null, "test-thread");
  expect(same?.record.payload).not.toHaveProperty("livePaneState");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({ ...view, title: "New title" });
  expect((await send("now?", null, "test-thread"))?.record.payload).not.toHaveProperty(
    "livePaneState",
  );
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({
    ...view,
    liveState: "Issue title: Hand edited again " + "界".repeat(8000),
  });
  const changed = await send("and now?", null, "test-thread");
  const payload = changed?.record.payload as Record<string, unknown>;
  expect(payload.livePaneState).toContain("Hand edited again");
  expect(new TextEncoder().encode(String(payload.livePaneState)).length).toBeLessThanOrEqual(6500);
  expect((await send("now?", null, "another-thread"))?.record.payload).toHaveProperty(
    "livePaneState",
  );

  // A dragged-in item keeps the live pane's context; a restored send's own reference does not repeat it.
  const restored = first!.reference;
  const href = /\(([^)]+)\)/.exec(restored)![1]!;
  const droppedId = "dropped-1";
  const dropped = `[Mail](${href.slice(0, href.lastIndexOf("/") + 1)}${droppedId})`;
  expect(send(`about ${dropped}`, null, "test-thread")).not.toBeNull();
  const restoredId = /\/([^/)]+)\)/.exec(restored)![1]!;
  expect(send(`again ${restored}`, null, "test-thread", new Set([restoredId]))).toBeNull();
  // A pasted snapshot reference with no record behind it does not stop a fresh capture.
  expect(send(`again ${restored}`, null, "test-thread")).not.toBeNull();
  // A restored retry leaves a newer pane state for the next send.
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({
    ...view,
    liveState: "Issue title: Retried",
  });
  expect(send(`again ${restored}`, null, "retry-thread", new Set([restoredId]))).toBeNull();
  expect(send("now?", null, "retry-thread")?.record.payload).toHaveProperty("livePaneState");

  // A queued edit's capture always carries the state and leaves the fingerprint for the next send.
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({
    ...view,
    liveState: "Issue title: Edited",
  });
  expect(send("now?", null, "edit-thread")?.record.payload).toHaveProperty("livePaneState");
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(
      appViewContextForSend("edit", null, "edit-thread", new Set(), { replacesSnapshot: true })
        ?.record.payload,
    ).toHaveProperty("livePaneState");
  }
  expect(send("later", null, "edit-thread")?.record.payload).not.toHaveProperty("livePaneState");

  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(null);
  expect(await send("now?", null, "test-thread")).toBeNull();
});

describe("resolveAppViewChipTarget", () => {
  const entries = workspaceAppEntries();
  const app = entries[0]!;

  it("finds the app by id and carries the page the chip recorded", () => {
    const url = `${app.url}/inbox`;
    expect(resolveAppViewChipTarget({ payload: { appId: app.appId, url } }, "x", entries)).toEqual({
      entry: app,
      url,
    });
  });

  it("falls back to the label, with no page, when the record is missing or has no app id", () => {
    expect(resolveAppViewChipTarget(undefined, app.displayName, entries)).toEqual({
      entry: app,
      url: undefined,
    });
  });

  it("finds a connected workspace app by its qualified rpc appId", () => {
    const notebook = {
      ...app,
      workspaceId: "ws-0123456789abcdef",
      appId: "notebook",
      displayName: "Notebook",
      url: "https://workspace-a.example/notebook",
    };
    const url = "https://workspace-a.example/notebook/notes/1";
    expect(
      resolveAppViewChipTarget(
        { payload: { appId: "ws-0123456789abcdef:notebook", url } },
        "Notebook",
        [...entries, notebook],
      ),
    ).toEqual({ entry: notebook, url });
  });

  it("returns null for an app that is not in this build's catalog", () => {
    expect(
      resolveAppViewChipTarget({ payload: { appId: "gone", url: 3 } }, "Gone", entries),
    ).toBeNull();
  });
});

describe("appViewContextFromDrop", () => {
  const entries = workspaceAppEntries();
  const base = entries[0]!;
  const origin = new URL(base.url).origin;
  const mail = {
    ...base,
    appId: "mail",
    displayName: "Mail",
    url: `${origin}/mail-2`,
  };
  const rootApp = {
    ...base,
    appId: "portal",
    displayName: "Portal",
    url: origin,
  };
  const catalog = [rootApp, mail];

  it("turns a dropped workspace app URL and plain-text title into an app-view context chip", () => {
    const url = `${origin}/mail-2/home?destination=mail&thread=1a20306a920cbb57&selected=1a20306a920cbb57`;
    const dropped = appViewContextFromDrop(
      `# comment\r\n${url}\r\nhttps://other.example/ignored`,
      "Verify your email for Brain",
      catalog,
    );
    expect(dropped).not.toBeNull();
    expect(dropped?.record.kind).toBe("app-view");
    expect(dropped?.record.label).toBe("Verify your email for Brain");
    expect(dropped?.record.payload).toMatchObject({
      app: "Mail",
      appId: "mail",
      url,
      title: "Verify your email for Brain",
    });
    expect(dropped?.reference).toContain("t3-context://v1/app-view/");
    expect(resolveAppViewChipTarget(dropped?.record, dropped!.record.label, catalog)).toEqual({
      entry: mail,
      url,
    });
  });

  it("falls back to the app display name when text/plain is empty or repeats the URL", () => {
    const url = `${origin}/mail-2/home?thread=abc`;
    expect(appViewContextFromDrop(url, "", catalog)?.record.label).toBe("Mail");
    expect(appViewContextFromDrop(url, url, catalog)?.record.label).toBe("Mail");
  });

  it("ignores URLs outside known workspace apps, prefix collisions, traversal, and non-http schemes", () => {
    for (const candidate of [
      "https://evil.example/mail-2/home?thread=1",
      `${origin}/mail-20/home?thread=1`,
      `${origin}/mail-2/../other`,
      "javascript:alert(1)",
      "file:///etc/passwd",
      "# only a comment\n   ",
    ]) {
      expect(appViewContextFromDrop(candidate, "Title", [mail]), candidate).toBeNull();
    }
  });
});

it("separates source work from canvas edits and never borrows another tab's selection", () => {
  const editor = { id: "figcraft", name: "FigCraft", source: false };
  const selectedItem = {
    key: "editor:figcraft",
    appId: "figcraft",
    appName: "FigCraft",
    id: "2",
    title: "Rectangle",
    documentId: "1",
    kind: "rectangle",
    metadata: { editTool: "agent_native_edit_selection", editTarget: "fixture" },
  };
  const payload = (value: typeof editor & { modWorkspace?: boolean }) =>
    appViewContextForSend("make it purple", null, "test", new Set(), {
      editor: value,
      selectedItem,
    })?.record.payload;
  expect(payload(editor)).toMatchObject({
    selection: expect.stringContaining("fixture"),
    note: expect.stringContaining("applied=true"),
  });
  expect(payload({ ...editor, source: true, modWorkspace: true })).toMatchObject({
    note: expect.stringContaining(".agent-native-mod-guide.md"),
  });
  expect(payload({ ...editor, source: true })).toMatchObject({
    selection: "",
    note: expect.stringContaining("mod workspace"),
  });
  expect(payload({ id: "vectorcraft", name: "VectorCraft", source: false })).toMatchObject({
    selection: "",
    note: expect.stringContaining("No editable selection"),
  });
});

it("emits truthful read-only notes when screenshots are attached or omitted for non-vision models", () => {
  const editor = { id: "excalidraw", name: "Excalidraw", source: false };
  const attached = appViewContextForSend("What is on my board?", null, "screen-1", new Set(), {
    editor,
    screenCapture: {
      attached: true,
      appKey: "editor:excalidraw",
      appId: "excalidraw",
      appName: "Excalidraw",
      url: "https://excalidraw.com/",
      routeKind: "hosted",
    },
  })?.record.payload;
  expect(attached).toMatchObject({
    appId: "excalidraw",
    url: "https://excalidraw.com/",
    routeKind: "hosted",
    screenshotAttached: true,
    note: expect.stringContaining("There is no verified live canvas edit tool"),
  });

  const nonVision = appViewContextForSend("What is on my board?", null, "screen-2", new Set(), {
    editor,
    screenCapture: {
      attached: false,
      appKey: "editor:excalidraw",
      appId: "excalidraw",
      appName: "Excalidraw",
      url: "t3code://excalidraw.artcraft.invalid/",
      routeKind: "local",
      omittedReason: "non-vision-model",
    },
  })?.record.payload;
  expect(nonVision).toMatchObject({
    appId: "excalidraw",
    routeKind: "local",
    screenshotAttached: false,
    note: expect.stringContaining("does not support images"),
  });

  const localStandalone = appViewContextForSend("Check this layout", null, "screen-3", new Set(), {
    screenCapture: {
      attached: true,
      appKey: "editor:local:demo",
      appId: "local:demo",
      appName: "Demo App",
      url: "t3code://local-demo.local/",
      routeKind: "local",
    },
  })?.record.payload;
  expect(localStandalone).toMatchObject({
    appId: "local:demo",
    app: "Demo App",
    screenshotAttached: true,
  });
});
