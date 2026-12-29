import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  editorChatMatchesProject,
  editorFeatureTarget,
  messageBoxAppearanceRequest,
  startEditorFeature,
} from "./editorFeatureRequest";
import { source } from "./sourceClient";

vi.mock("./library", () => ({ t3App: { id: "t3", name: "T3" } }));
vi.mock("./sourceClient", () => ({ source: vi.fn(), hasT3: true }));
const records = vi.hoisted(() => ({
  shell: vi.fn(),
  draft: vi.fn(),
  project: vi.fn(),
}));
vi.mock("~/state/entities", () => ({
  readThreadShell: records.shell,
  readProject: records.project,
}));
vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: { getState: () => ({ getDraftSessionByRef: records.draft }) },
}));

const toolbarRequest =
  "Add a labeled toolbar at the top of FigCraft with a Classic tools option in the View menu.";
// The clean checkout each started turn records as its source baseline.
const baseline = { digest: "", stamp: undefined };

it.each([
  "Please add a labelled toolbar to FigCraft with an option in the View menu.",
  "Please add draggable snippets to the canvas as a widget I can insert and type into",
  "Could you add a toolbar button for batch export?",
  "Make it so I can crop every image before saving",
  "Let me drop several images into the app and compress them in one go",
  "Add a button to export the selection as PNG",
  "I’d like an option to remove transparency from all future exports",
  "Add support for custom page sizes",
  "I want a reusable annotation tool that snaps to the grid",
  "Please add drag and drop to this editor",
  "Implement a keyboard shortcut to flip a layer",
  "Can you make the editor remember my last brush size?",
  "Add a new feature to automatically number the pages",
  "Build a plugin that converts selections into components",
])("recognizes an editor change: %s", (prompt) => {
  expect(editorFeatureTarget("figcraft", prompt)?.id).toBe("figcraft");
});

it.each([
  ["figcraft", "excalidraw", toolbarRequest],
  [
    "excalidraw",
    "figcraft",
    "Add a labelled toolbar to Excalidraw with a grid toggle under the Tools menu.",
  ],
  [
    "figcraft",
    "excalidraw",
    "Add a button to the FigCraft toolbar to export the current frame as SVG.",
  ],
  [
    "excalidraw",
    "figcraft",
    "Add a button to the Excalidraw toolbar to export the current frame as SVG.",
  ],
  ["figcraft", "excalidraw", "Add a button to FigCraft’s toolbar to export to Excalidraw"],
  ["excalidraw", "figcraft", "Add a button to the Excalidraw toolbar to import from FigCraft"],
  [
    "figcraft",
    "excalidraw",
    "Customize the FigCraft app in code. Change the top-right Share button label to “Share file”.",
  ],
  ["figcraft", "excalidraw", "Customize FigCraft so the Share button reads “Share file”."],
  [
    "photocraft",
    "excalidraw",
    "Change the blue New… button on PhotoCraft’s home screen to say “New canvas…”. Keep the same action and layout.",
  ],
  ["excalidraw", "figcraft", "Change Excalidraw so the Share button reads Share file"],
  ["excalidraw", "figcraft", "Make the Share button in Excalidraw say Share file"],
  ["excalidraw", "figcraft", "Edit the Excalidraw source so the Share button reads Share file"],
  ["super-productivity", "figcraft", "Make the Start button in Super Productivity say “Begin”"],
  [
    "figcraft",
    "excalidraw",
    "Change FigCraft so the Share button says “Share file”. Leave the canvas untouched.",
  ],
  ["super-productivity", "figcraft", "Please customize Super Productivity so tasks start paused."],
  [
    "figcraft",
    "excalidraw",
    "Change the app so the top-right Share button in FigCraft reads “Share file”.",
  ],
  [
    "super-productivity",
    "figcraft",
    "Add a toolbar button in Super Productivity to open the current task",
  ],
])("routes to %s and refuses %s for %s", (owner, other, prompt) => {
  expect(editorFeatureTarget(owner, prompt)?.id).toBe(owner);
  expect(editorFeatureTarget(other, prompt)).toBeUndefined();
});

it.each([
  "Add a labeled toolbar at the top of the selected FigCraft frame",
  "Add a labelled toolbar to the FigCraft mockup with a Classic tools option in the View menu.",
  "Add a labeled toolbar to FigCraft",
  "Add a labeled toolbar to the selected frame with a toggle in the View menu",
  "Add a labeled toolbar to FigCraft with a toggle in the View menu of my mockup",
  "Add a labeled toolbar to FigCraft with a toggle in the View menu of this frame",
  "Add a label to the toolbar in this frame",
  "Add a labeled toolbar to FigCraft with a View menu option as HTML markup",
  toolbarRequest + " `<button>Classic tools</button>`",
  "Change the blue New… button on FigCraft’s home screen mockup to say “New canvas…”",
  "Change the blue New… button on FigCraft’s home screen to say “New canvas…” in this frame",
  "Change FigCraft so the selected rectangle is blue",
  "Change the FigCraft drawing so the Share button reads Share file",
  "Make the selected Share button in FigCraft say Share file",
  "Make the Share button in FigCraft say Share file on this canvas",
  "Edit the FigCraft source text so it fits in this frame",
  "Customize the color of this rectangle",
  "Customize this rectangle so its fill matches the background",
  "Customize the FigCraft mockup so its Share button is blue",
  "How do I customize FigCraft so the Share button is larger?",
  "Rename the selected Discover frame to Trail guide",
  "Draw a flowchart showing how to add a toolbar button",
  "Create a mockup of a toolbar with a new export button",
  "Add a button to this wireframe",
  "Add a code block to the board",
  "Make this widget blue",
  "Write code for a draggable widget",
  "Can I add a reusable widget?",
  "How do I add a keyboard shortcut?",
  "Do not implement a new toolbar feature",
  "Please add a label that says ‘Add a new feature’",
  'Add a card titled "Build a plugin"',
  "Can you explain how to add a button to the toolbar?",
  "Could this support plugins?",
  "Add two text boxes so I can label the arrows",
  "Make a diagram of a reusable tool",
  "Add a widget",
  "Add a text label about a keyboard shortcut",
  "Add a note explaining support for plugins",
  "Let me know if you can make a new tool",
  "Let me draw one rectangle",
  "Let me draw several rectangles",
  "Add a button that says Close",
  "Add a widget that looks like a dashboard",
  "Add 'Implement a new feature' at the top of the page",
  "Let me see a few examples of plugins",
])("keeps canvas content and unresolved intent in chat: %s", (prompt) => {
  expect(editorFeatureTarget("figcraft", prompt)).toBeUndefined();
});

it("routes a PhotoCraft comment-box appearance change to the visible editor", () => {
  const prompt =
    "I meant PhotoCraft, not this app: give the comment box in PhotoCraft's Layer comments panel a thin accent-colored border. Change nothing else.";
  expect(editorFeatureTarget("photocraft", prompt)?.id).toBe("photocraft");
  expect(editorFeatureTarget("excalidraw", prompt)).toBeUndefined();
  const followUp = "Make the border a little thicker.";
  expect(editorFeatureTarget("photocraft", followUp)).toBeUndefined();
  expect(editorFeatureTarget("photocraft", followUp, false, prompt)?.id).toBe("photocraft");
  expect(editorFeatureTarget("excalidraw", followUp, false, prompt)).toBeUndefined();
  expect(
    editorFeatureTarget("photocraft", "Give the selected text box a thin accent-colored border."),
  ).toBeUndefined();
});

it("requires a matching PhotoCraft context for a generic message-box appearance request", () => {
  const prompt = "Give the message box a thin accent-colored border. Change nothing else.";
  expect(messageBoxAppearanceRequest(prompt)).toBe(true);
  expect(editorFeatureTarget("unknown", prompt)).toBeUndefined();
  expect(editorFeatureTarget("t3", prompt)).toBeUndefined();
  expect(editorFeatureTarget("photocraft", prompt)?.id).toBe("photocraft");
  expect(messageBoxAppearanceRequest("Draw a text box with a border.")).toBe(false);
});

it("routes only a publish request or an open listing refinement to the managed app", () => {
  expect(editorFeatureTarget("posthog", "Publish this as a mod")).toMatchObject({
    id: "posthog",
    listing: "create",
  });
  expect(editorFeatureTarget("figcraft", "Can you publish this as a mod?")).toMatchObject({
    id: "figcraft",
    listing: "create",
  });
  expect(
    editorFeatureTarget("figcraft", "I’d like to publish my changes as a mod called Dark Grid"),
  ).toMatchObject({
    id: "figcraft",
    listing: "create",
  });
  expect(editorFeatureTarget("figcraft", "Could you share my recent edit as a mod?")).toMatchObject(
    {
      id: "figcraft",
      listing: "create",
    },
  );
  expect(editorFeatureTarget("t3", "Please publish my custom mod.")?.id).toBe("t3");
  expect(editorFeatureTarget("figcraft", "Publish custom mod")?.id).toBe("figcraft");
  expect(
    editorFeatureTarget(
      "posthog",
      "Publish my custom mod for the Options button only. Leave out the other layout change.",
    )?.listing,
  ).toBe("create");
  expect(editorFeatureTarget("posthog", "Don't publish this as a mod")).toBeUndefined();
  expect(editorFeatureTarget("posthog", 'Add a label "Publish this as a mod"')).toBeUndefined();
  expect(editorFeatureTarget("posthog", "How do I publish this as a mod?")).toBeUndefined();
  expect(editorFeatureTarget("figcraft", "Share this mod")?.listing).toBe("create");
  expect(editorFeatureTarget("t3", "Update my mod listing")?.listing).toBe("refine");
  expect(editorFeatureTarget("t3", "Update my mods")?.listing).toBeUndefined();
  const refine = "Name it Simple buttons, use 🪶 and replace the first screenshot.";
  expect(editorFeatureTarget("posthog", refine)).toBeUndefined();
  expect(editorFeatureTarget("posthog", refine, true)).toMatchObject({
    id: "posthog",
    listing: "refine",
  });
  expect(editorFeatureTarget("unknown", refine, true)).toBeUndefined();
});

function setup() {
  const workspace = "/fixture/managed";
  const prompt = "  Add support for exporting multiple selections.\nPreserve the original.  ";
  const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("original") };
  const send = vi.fn(async () => ref);
  const request = {
    ref,
    appId: "figcraft",
    title: "FigCraft",
    prompt,
    modelSelection: { instanceId: ProviderInstanceId.make("local-selected"), model: "selected" },
    runtimeMode: "approval-required" as const,
  };
  const call = vi.mocked(source).mockReset();
  call.mockResolvedValueOnce({ workspace });
  return { send, request, call, workspace };
}

it("rejects a moved chat or workspace before the composer has rerendered", () => {
  const { request } = setup();
  const projectId = ProjectId.make("original");
  const workspaceRoot = "/fixture/scratch";
  const current = () => editorChatMatchesProject(request.ref, projectId, workspaceRoot);
  records.project.mockReturnValue({ workspaceRoot });
  records.draft.mockReturnValue({ projectId });
  expect(current()).toBe(true);
  records.draft.mockReturnValue({ projectId: "other" });
  expect(current()).toBe(false);
  records.shell.mockReturnValue({ projectId });
  expect(current()).toBe(true);
  records.shell.mockReturnValue({ projectId: "other" });
  expect(current()).toBe(false);
  records.shell.mockReturnValue({ projectId });
  records.project.mockReturnValue({ workspaceRoot: "/fixture/other" });
  expect(current()).toBe(false);
});

it("starts one turn with the original request and only the verified workspace", async () => {
  const { request, workspace, call, send } = setup();
  call.mockResolvedValueOnce({ draftDigest: "" });
  const current = () => true;
  expect(await startEditorFeature(request, current, send)).toBe("started");
  expect(call.mock.calls).toEqual([
    [{ action: "editorPrepare", id: "figcraft" }],
    [{ action: "sourceDraft", id: "figcraft", workspace }],
  ]);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...request,
    workspace,
    isCurrent: current,
    baseline,
  });
});

it("prepares T3 from ordinary chat and starts the same guarded source turn", async () => {
  const { request, workspace, call, send } = setup();
  const prompt = "Add a toolbar button to pin the active project";
  const target = editorFeatureTarget("t3", prompt);
  expect(target).toMatchObject({ id: "t3", name: "T3" });
  expect(editorFeatureTarget("t3", "Pin the active project")).toBeUndefined();
  expect(editorFeatureTarget("unknown", prompt)).toBeUndefined();
  const current = () => true;
  const input = { ...request, prompt, appId: target!.id, title: target!.name };
  call.mockResolvedValueOnce({ draftDigest: "" });
  expect(await startEditorFeature(input, current, send)).toBe("started");
  expect(call.mock.calls).toEqual([
    [{ action: "prepare" }],
    [{ action: "sourceDraft", id: "t3", workspace }],
  ]);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...input,
    workspace,
    isCurrent: current,
    baseline,
  });
});

it("preserves the current model, permission mode and thread on a failed start and retry", async () => {
  const { request, call, send, workspace } = setup();
  const original = { ...request, runtimeMode: "auto" as const };
  call
    .mockResolvedValueOnce({ draftDigest: "" })
    .mockResolvedValueOnce({ workspace })
    .mockResolvedValueOnce({ draftDigest: "" });
  send.mockRejectedValueOnce(new Error("offline"));
  const isCurrent = () => true;
  const attempt = () => startEditorFeature(original, isCurrent, send);
  await expect(attempt()).rejects.toThrow("offline");
  expect(await attempt()).toBe("started");
  expect(call.mock.calls).toEqual([
    [{ action: "editorPrepare", id: "figcraft", authorized: true }],
    [{ action: "sourceDraft", id: "figcraft", workspace }],
    [{ action: "editorPrepare", id: "figcraft", authorized: true }],
    [{ action: "sourceDraft", id: "figcraft", workspace }],
  ]);
  expect(send.mock.calls).toEqual([
    [{ ...original, workspace, isCurrent, baseline }],
    [{ ...original, workspace, isCurrent, baseline }],
  ]);
});

it("reuses the same source session for follow-up features after verifying its folder", async () => {
  const { request, send, call, workspace } = setup();
  call.mockReset().mockResolvedValueOnce({ draftDigest: "" });
  const isCurrent = () => true;
  await startEditorFeature(request, isCurrent, send, workspace);
  expect(call).toHaveBeenCalledExactlyOnceWith({
    action: "sourceDraft",
    id: request.appId,
    workspace,
  });
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...request, workspace, isCurrent, baseline });
});

it("refuses to edit an unreviewed draft and never discards or stages changes", async () => {
  const { request, call, send } = setup();
  call.mockResolvedValueOnce({ draftDigest: "existing" });
  expect(await startEditorFeature(request, () => true, send)).toBe("dirty");
  expect(send).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(2);
});

it("stops when the app, project or composer changes during preparation or inspection", async () => {
  const { request, call, send, workspace } = setup();
  let current = true;
  const preparing = startEditorFeature(request, () => current, send);
  current = false;
  expect(await preparing).toBe("stale");
  expect(call).toHaveBeenCalledOnce();

  current = true;
  call.mockResolvedValueOnce({ workspace }).mockImplementationOnce(async () => {
    current = false;
    return { draftDigest: "" };
  });
  expect(await startEditorFeature(request, () => current, send)).toBe("stale");
  expect(send).not.toHaveBeenCalled();
});

it("preserves a declined setup, refuses an unverified workspace and permits retry", async () => {
  const { request, call, send, workspace } = setup();
  call
    .mockReset()
    .mockResolvedValueOnce({ setupIssue: "cancelled" })
    .mockResolvedValueOnce({ setupIssue: "failed" })
    .mockResolvedValueOnce({ workspace })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ workspace })
    .mockResolvedValueOnce({ draftDigest: "" });
  const attempt = () => startEditorFeature(request, () => true, send);
  expect(await attempt()).toBe("cancelled");
  expect(await attempt()).toBe("failed");
  expect(await attempt()).toBe("failed");
  expect(send).not.toHaveBeenCalled();
  expect(await attempt()).toBe("started");
  expect(send).toHaveBeenCalledOnce();
});
