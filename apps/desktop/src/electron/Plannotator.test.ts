// oxlint-disable effecttsgo/node-builtin-import -- Verify draft recovery against a disposable review file.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { reviewDraft, reviewFeedback } from "./Plannotator.ts";

vi.mock("electron", () => ({}));

it("accepts notes only for the open review and distinguishes dismissal from failure", () => {
  const plan = "/reviews/Plan.md";
  const parse = (decision: string, extra = {}) =>
    reviewFeedback(JSON.stringify({ target: plan, decision, ...extra }), plan);
  expect(parse("annotated", { feedback: "Check the distance." })).toBe("Check the distance.");
  expect(parse("annotated", { nothingToSend: true, feedback: "No feedback" })).toBe("");
  expect(parse("dismissed")).toBe("");
  expect(parse("annotated", { target: "/other.md", feedback: "Wrong file" })).toBeUndefined();
  expect(parse("annotated")).toBeUndefined();
  expect(parse("unknown", { feedback: "No" })).toBeUndefined();
  expect(reviewFeedback("bad output", plan)).toBeUndefined();
});

it("omits a completed save only for the same verified file, without modifying the persisted draft", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "review-draft-"));
  const plan = NodePath.join(root, "Plan.md");
  try {
    const bytes = "# Plan\r\nSaved.\r\n";
    await NodeFSP.writeFile(plan, bytes);
    const hash = "sha256:" + NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    const sourceSave = {
      enabled: true,
      kind: "local-text-file",
      scope: "single-file",
      path: plan,
      hash,
      size: Buffer.byteLength(bytes),
    };
    const change = {
      key: "file:" + plan,
      path: plan,
      beforeText: "# Plan\n",
      afterText: "# Plan\nSaved.\n",
      afterHash: hash,
      sourceSave,
    };
    const draft = {
      annotations: [],
      codeAnnotations: [],
      globalAttachments: [],
      draftGeneration: 7,
      ts: 1234,
      savedFileChanges: [change],
    };
    expect(await reviewDraft(plan, draft)).toEqual({ ...draft, savedFileChanges: [] });
    expect(draft.savedFileChanges).toEqual([change]);
    // An in-flight edit, failed/cancelled save, or another document must still be offered.
    for (const extra of [
      { editedMarkdown: "" },
      { editedDocuments: [{ path: plan, text: "newer" }] },
      { annotations: [{ id: "keep" }] },
      { codeAnnotations: [{}] },
      { globalAttachments: [{}] },
      { documents: [{ path: "other.md", annotations: [{}] }] },
      { futureDraftField: "unknown" },
      { savedFileChanges: [change, change] },
      { savedFileChanges: [{ ...change, path: "other.md" }] },
      { savedFileChanges: [{ ...change, sourceSave: { ...sourceSave, path: "other.md" } }] },
      { savedFileChanges: [{ ...change, afterText: "unsaved" }] },
      { savedFileChanges: [{ ...change, afterHash: "different" }] },
    ]) {
      const pending = { ...draft, ...extra };
      expect(await reviewDraft(plan, pending)).toBe(pending);
    }
    // Same size, different contents.
    await NodeFSP.writeFile(plan, bytes.replace("Saved", "Other"));
    expect(await reviewDraft(plan, draft)).toBe(draft);
    expect(await NodeFSP.readFile(plan, "utf8")).toContain("Other");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
