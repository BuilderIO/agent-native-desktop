import { shellAppKey, workspaceAppEntries } from "@agent-native/shell";
import {
  formatComposerContextReference,
  projectUserMessageForProvider,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  modContext,
  withoutLivePaneAppViews,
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
    selection: "",
    note: expect.stringMatching(/read \.agent-native-mod-guide\.md [^.]*file types/i),
  });
  expect(payload({ ...editor, source: true })).toMatchObject({
    selection: "",
    note: expect.stringContaining("mod workspace"),
  });
  expect(payload({ ...editor, source: true })).toMatchObject({
    note: expect.stringContaining("instead of generating files"),
  });
  expect(payload({ id: "vectorcraft", name: "VectorCraft", source: false })).toMatchObject({
    selection: "",
    note: expect.stringContaining("No editable selection"),
  });
});

it("keeps the separate app target when status times out and excludes stale native selections", async () => {
  const shell = await import("@agent-native/shell");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(null);
  const selectedItem = {
    appId: "ghostty",
    appName: "Ghostty",
    key: "native:ghostty:local:one",
    id: "highlight",
    kind: "text",
    title: "Selected text",
    documentId: "selection",
    metadata: { text: "synthetic build failure" },
  };
  const native = { id: "ghostty", name: "Ghostty" };
  const project = (scope: string, target = native) => {
    const { record, reference } = appViewContextForSend("Explain this", null, scope, new Set(), {
      native: target,
      selectedItem,
      appState: null,
    })!;
    return projectUserMessageForProvider({
      text: "Explain this " + reference,
      context: { version: 1, records: [record] },
    });
  };
  expect(project("local:one")).toContain("synthetic build failure");
  expect(project("local:one")).toContain("Never run or insert");
  expect(project("local:two")).toContain("Ghostty");
  expect(project("local:two")).not.toContain("synthetic build failure");
  expect(project("remote:one")).not.toContain("synthetic build failure");
  expect(project("local:one", { id: "zed", name: "Zed" })).not.toContain("synthetic build failure");
  expect(
    appViewContextForSend("Explain this", null, "local:one", new Set(), { selectedItem }),
  ).toBeNull();
});

it("tells the draw.io chat it can edit the saved diagram file", () => {
  const note = (id: string) => {
    const { record, reference } = appViewContextForSend(
      "Add a shape to route.drawio",
      null,
      "local:one",
      new Set(),
      { native: { id, name: id }, appState: null },
    )!;
    return projectUserMessageForProvider({
      text: reference,
      context: { version: 1, records: [record] },
    });
  };
  expect(note("drawio")).toContain("edit that file with your file tools");
  expect(note("drawio")).toContain("Click here to synchronize");
  expect(note("drawio")).toContain("never write the whole copy over newer work");
  expect(note("ghostty")).not.toContain("edit that file with your file tools");
});

it("sends the Kdenlive chat to its mod instructions", () => {
  const note = (id: string) => {
    const { record, reference } = appViewContextForSend(
      "Cut the pauses in trip.kdenlive",
      null,
      "local:one",
      new Set(),
      { native: { id, name: id }, appState: null },
    )!;
    return projectUserMessageForProvider({
      text: reference,
      context: { version: 1, records: [record] },
    });
  };
  expect(note("kdenlive")).toContain("call app_switch_to_dev_mode for this app first");
  expect(note("ghostty")).not.toContain("kdenlive projects");
});

it.each(["stackedit", "drawdb"])(
  "routes screen questions for %s to the visible guest",
  async (id) => {
    const shell = await import("@agent-native/shell");
    vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(null);
    const guest = {
      appId: id,
      displayName: id,
      kind: "stock-prebuilt" as const,
      supportsSourceEditing: false,
      running: true,
      mode: "stock" as const,
      devServer: null,
      workspace: null,
      activeJobs: [],
      installedMods: [],
      availableModsCount: 0,
      lastError: null,
    };
    const project = (editorId?: string, state = true) => {
      const { record, reference } = appViewContextForSend(
        "What's open?",
        null,
        "local",
        new Set(),
        {
          ...(editorId ? { editor: { id: editorId, name: editorId, source: false } } : {}),
          ...(state ? { appState: guest } : {}),
        },
      )!;
      return projectUserMessageForProvider({
        text: "What's open? " + reference,
        context: { version: 1, records: [record] },
      });
    };
    for (const text of [project(id), project(id, false), project()]) {
      expect(text.match(/agent_native_screenshot/g)).toHaveLength(1);
      expect(text).toContain("visible beside this chat");
      expect(text).toContain("If unavailable");
    }
    expect(project(id)).not.toContain("you can edit its local source");
    expect(project("figcraft")).not.toContain("agent_native_screenshot");
  },
);

it("separates feature requests from live drawing tools in the provider message", () => {
  const editor = {
    id: "excalidraw",
    name: "Excalidraw",
    source: false,
    prepareCreateTarget: () => ({ target: "board-1", activate: vi.fn() }),
  };
  const project = (source: boolean) => {
    const { record } = appViewContextForSend("Add a toolbar button", null, "test", new Set(), {
      editor: { ...editor, source, modWorkspace: source },
    })!;
    return projectUserMessageForProvider({
      text: "Add a toolbar button " + formatComposerContextReference(record),
      context: { version: 1, records: [record] },
    });
  };
  const canvas = project(false);
  expect(canvas).toContain("local source");
  expect(canvas).toContain("agent_native_create_content");
  expect(canvas).toContain("board-1");
  expect(canvas).toContain("fontSize (S 16, M 20, L 28, XL 36)");
  expect(canvas).toContain("verticalAlign (bound labels only)");
  expect(canvas).not.toContain("Do not edit source,");
  const feature = project(true);
  expect(feature).toContain("local source");
  expect(feature).toContain(".agent-native-mod-guide.md");
  expect(feature).not.toMatch(/board-1|createTarget|fontSize|preview before Keep/);
});

it.each([
  ["wordcraft", "WordCraft"],
  ["deckcraft", "DeckCraft"],
  ["gridcraft", "GridCraft"],
])("offers %s reads and updates only, never a create target", (id, name) => {
  const prepareCreateTarget = vi.fn(() => ({ target: "doc-1", activate: vi.fn() }));
  const { record } = appViewContextForSend("Make the totals bold", null, "test", new Set(), {
    editor: { id, name, source: false, prepareCreateTarget },
  })!;
  const projected = projectUserMessageForProvider({
    text: "Make the totals bold " + formatComposerContextReference(record),
    context: { version: 1, records: [record] },
  });
  expect(prepareCreateTarget).not.toHaveBeenCalled();
  expect(record.payload).not.toHaveProperty("createTarget");
  expect(projected).toContain("agent_native_read_elements");
  expect(projected).toContain("agent_native_update_elements");
  expect(projected).not.toMatch(/doc-1|opens a new document|Only claim creation/);
});

it.each(["calendar-2", "mail-2", "content-2"])(
  "keeps %s data tools and catalog identity without persisting edit instructions",
  (catalogId) => {
    const app = workspaceAppEntries().find((entry) => entry.catalogId === catalogId)!;
    const view = {
      appKey: shellAppKey(app),
      appId: app.appId,
      displayName: app.displayName,
      title: app.displayName,
      url: app.url,
      selection: "",
    };
    const project = (appKey: string, prompt: string) => {
      const { record, reference } = appViewContextForSend(
        prompt,
        { ...view, appKey },
        "same-chat",
      )!;
      return projectUserMessageForProvider({
        text: prompt + " " + reference,
        context: { version: 1, records: [record] },
      });
    };
    const feature = project(view.appKey, "Add a toolbar button");
    expect(feature).toContain(catalogId);
    expect(feature).not.toMatch(/custom_app_prepare|appPath/);
    expect(project(view.appKey, "Summarize this")).toContain("agent_native_app_");
    expect(project("unrecognized", "Add a toolbar button")).not.toContain("Labs catalog");
  },
);

it("keeps an editor side chat free of implicit screenshot attachments", () => {
  const editor = { id: "excalidraw", name: "Excalidraw", source: false };
  const payload = appViewContextForSend("What is on my board?", null, "screen-1", new Set(), {
    editor,
  })?.record.payload;
  expect(payload).toMatchObject({
    appId: "excalidraw",
    selection: "",
    note: expect.stringContaining("No editable selection"),
  });
  expect(payload).not.toHaveProperty("screenshotAttached");
});

it("keeps a removable mod chip in chat and projects the full brief only for the agent", () => {
  const record = modContext("Inbox", "diff --git " + "+line\n".repeat(4000) + "+last hunk");
  const text = formatComposerContextReference(record);
  const visible = withoutLivePaneAppViews(text, new Map([[record.contextId, record]]));
  expect(visible).toBe(text);
  expect(visible).toContain("Inbox");
  expect(visible).not.toContain("diff --git");
  expect(
    projectUserMessageForProvider({ text, context: { version: 1, records: [record] } }),
  ).toContain("last hunk");
  expect(
    projectUserMessageForProvider({
      text: "No attachment",
      context: { version: 1, records: [record] },
    }),
  ).not.toContain("last hunk");
});

it("carries the app's live state on every send and follows it from stock into dev mode", async () => {
  const shell = await import("@agent-native/shell");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(null);
  const stock = {
    appId: "figcraft",
    displayName: "FigCraft",
    kind: "stock-prebuilt" as const,
    running: true,
    mode: "stock" as const,
    devServer: null,
    workspace: null,
    activeJobs: [],
    installedMods: [],
    availableModsCount: 2,
    lastError: null,
  };
  const dev = {
    ...stock,
    kind: "local-source-dev" as const,
    mode: "dev" as const,
    workspace: "/managed/figcraft",
    activeJobs: [
      { kind: "build" as const, title: "FigCraft", stage: "prepare", elapsedSeconds: 4 },
    ],
  };
  const editor = { id: "figcraft", name: "FigCraft", source: false };
  const send = (appState: typeof stock | typeof dev, withEditor = true) => {
    const context = appViewContextForSend("is it ready?", null, "state-thread", new Set(), {
      ...(withEditor ? { editor } : {}),
      appState,
    })!;
    context.markDelivered();
    return context.record.payload as Record<string, unknown>;
  };
  // Unlike pane state, an unchanged app state is sent again: the agent reads it fresh each turn.
  expect(send(stock).liveAppState).toContain('"mode":"stock"');
  expect(send(stock).liveAppState).toContain('"mode":"stock"');
  const switched = send(dev);
  expect(switched.liveAppState).toContain('"mode":"dev"');
  expect(switched.liveAppState).toContain('"workspace":"/managed/figcraft"');
  expect(switched.liveAppState).toContain("instead of reporting it closed");
  for (const guidance of [send(stock).liveAppState, switched.liveAppState]) {
    expect(guidance).toContain("app_install_mod");
    expect(guidance).toContain("verify the result");
    expect(guidance).toContain("instructions only");
  }

  // An app chat with no pane or editor record still carries the state, and nothing else.
  const alone = send(dev, false);
  expect(alone).toEqual({
    app: "FigCraft",
    appId: "figcraft",
    liveAppState: expect.stringContaining('"activeJobs":[{"kind":"build"'),
  });
  const unsupported = {
    ...stock,
    appId: "plannotator",
    displayName: "Plannotator",
    supportsSourceEditing: false,
  };
  const unsupportedView = appViewContextForSend("Rename Edit", null, "state-thread", new Set(), {
    appState: unsupported,
  })!;
  expect(unsupportedView.record.payload).toMatchObject({
    appId: "plannotator",
    sourceEditor: "unsupported",
    liveAppState: expect.stringContaining(
      "Options → Settings → Display → Text size changes document text only. Use app_set_setting",
    ),
  });
  // Another app's pane beside the chat never takes this app's state.
  expect(
    appViewContextForSend("hi", null, "state-thread", new Set(), {
      editor: { id: "excalidraw", name: "Excalidraw", source: false },
      appState: stock,
    })?.record.payload,
  ).not.toHaveProperty("liveAppState");
  expect(appViewContextForSend("hi", null, "state-thread")).toBeNull();
});
