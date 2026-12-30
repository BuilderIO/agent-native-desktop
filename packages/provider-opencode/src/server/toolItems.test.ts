import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  MAX_TOOL_OUTPUT_IMAGES,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  reportsAppChange,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";

import { openCodeToolOutput, openCodeToolTurnItem } from "./toolItems.ts";

describe("openCodeToolOutput", () => {
  it("preserves inline raster file content and leaves other files unserved", () => {
    const output = openCodeToolOutput("Preview complete", [
      { uri: "https://example.com/preview.png", mime: "image/png" },
      { uri: "file:///tmp/preview.png", mime: "image/png" },
      { uri: "data:image/svg+xml;base64,AAAA", mime: "image/svg+xml" },
      { uri: "data:image/png;base64,AAAA", mime: "image/jpeg" },
      { uri: "data:image/png;base64,", mime: "image/png" },
      { uri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" },
    ]);
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "iVBORw0KGgo=" }]);
    expect(output).toEqual({
      content: [
        { type: "text", text: "Preview complete" },
        { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
      ],
    });
    expect(openCodeToolOutput("Text result")).toBe("Text result");
    const oversized = "A".repeat(MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH + 4);
    const bounded = openCodeToolOutput(
      "Preview complete",
      Array.from({ length: MAX_TOOL_OUTPUT_IMAGES + 2 }, (_, index) => ({
        uri: `data:image/png;base64,${index === 0 ? oversized : "AQ=="}`,
        mime: "image/png",
      })),
    );
    expect(typeof bounded === "object" ? bounded.content.length : 0).toBe(
      MAX_TOOL_OUTPUT_IMAGES + 1,
    );
    const images = toolOutputImages(bounded);
    expect(images[0]?.data?.length).toBe(oversized.length);
    expect(images[1]?.data).toBe("AQ==");
  });
});

describe("openCodeToolTurnItem", () => {
  it.each([
    {
      name: "deletion",
      toolName: "edit",
      input: { oldString: "old\n", newString: "", newText: "fallback" },
      metadata: undefined,
      expected: { oldStr: "old\n", newStr: "", operation: "edit" },
    },
    {
      name: "new file",
      toolName: "write",
      input: { content: "new\n" },
      metadata: { exists: false },
      expected: { newStr: "new\n", operation: "create" },
    },
  ])("preserves exact file content for $name", ({ toolName, input, metadata, expected }) => {
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("tool-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: toolName,
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      {
        name: toolName,
        input: { filePath: "src/index.ts", ...input },
        output: undefined,
        completedMetadata: metadata,
      },
    );
    expect(item).toMatchObject({ type: "file_change", fileName: "src/index.ts", ...expected });
  });

  it.each([
    ["running", "patch", "*** Update File: src/my file.ts\r\n@@\r\n-old\r\n+new", "src/my file.ts"],
    ["failed", "patch", "*** Add File: new.ts\n+new", "new.ts"],
    ["running", "apply_patch", "*** Delete File: old.ts", "old.ts"],
    ["running", "patch", "*** Delete File: a.ts\n*** Add File: b.ts\n+new", "patch"],
    ["running", "patch", "*** Update File: a.ts\n*** Move to: b.ts", "patch"],
  ] as const)("labels a %s %s without file metadata for %s", (status, name, body, fileName) => {
    const base = {
      id: TurnItemId.make("patch-item"),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status,
      title: name,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-12-16T00:00:00Z"),
    };
    const output = status === "failed" ? "Patch failed: file already exists\n" : undefined;
    const item = openCodeToolTurnItem(base, {
      name,
      input: { patchText: `*** Begin Patch\n${body}\n*** End Patch\n` },
      output,
      completedMetadata: undefined,
    });
    expect(item).toEqual({ ...base, type: "file_change", fileName, diffStr: output });
  });

  it("lists the files of an OpenCode 2 patch", () => {
    const patch = (name: string) =>
      `Index: ${name}\n${"=".repeat(67)}\n--- ${name}\n+++ ${name}\n@@ -1,1 +1,2 @@\n keep\n+${name}\n`;
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("patch-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: "patch",
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      // Shape of OpenCode 2.5 `patch` metadata.
      {
        name: "patch",
        input: { patchText: "*** Begin Patch" },
        output: "Success.",
        completedMetadata: {
          files: [
            { file: "a.ts", status: "modified", additions: 1, deletions: 0, patch: patch("a.ts") },
            { file: "b.ts", status: "added", additions: 2, deletions: 1, patch: patch("b.ts") },
          ],
        },
      },
    );
    expect(item).toMatchObject({
      type: "file_change",
      fileName: "a.ts",
      changes: [
        { operation: "modified", path: "a.ts" },
        { operation: "added", path: "b.ts" },
      ],
    });
  });

  it.each([
    { names: ["first", "second"], listed: true },
    { names: ["first"], listed: false },
  ])("names the files an apply_patch added: $names", ({ names, listed }) => {
    const patch = (name: string) =>
      `Index: /workspace/${name}.txt\n${"=".repeat(67)}\n--- /workspace/${name}.txt\n+++ /workspace/${name}.txt\n@@ -0,0 +1,1 @@\n+${name}\n`;
    const diff = `${names.map(patch).join("\n")}\n`;
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("patch-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: "apply_patch",
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      // Captured from OpenCode 1.19.4.
      {
        name: "apply_patch",
        input: { patchText: names.map((name) => `*** Add File: ${name}.txt\n+${name}`).join("\n") },
        output: "Success. Updated the following files",
        completedMetadata: {
          diff,
          files: names.map((name) => ({ filePath: `/workspace/${name}.txt`, type: "add" })),
        },
      },
    );
    const changes = names.map((name) => ({ operation: "add", path: `/workspace/${name}.txt` }));
    expect(item).toMatchObject({ fileName: "/workspace/first.txt", diffStr: diff });
    expect(item.type === "file_change" && item.changes).toEqual(listed ? changes : undefined);
  });

  it.each([
    {
      toolName: "edit",
      input: { filePath: "sample.txt", oldString: "line6", newString: "line six" },
    },
    {
      toolName: "apply_patch",
      input: {
        patchText:
          "*** Begin Patch\n*** Update File: sample.txt\n@@\n-line6\n+line six\n*** End Patch\n",
      },
    },
  ])("keeps the OpenCode 2 patch of a $toolName call", ({ toolName, input }) => {
    const patch = `Index: /workspace/sample.txt\n${"=".repeat(67)}\n--- /workspace/sample.txt\n+++ /workspace/sample.txt\n@@ -4,5 +4,5 @@\n line4\n line5\n-line6\n+line six\n line7\n line8\n`;
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("edit-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: toolName,
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-12-16T00:00:00Z"),
      },
      // Shape captured from OpenCode 2.5.1.
      {
        name: toolName,
        input,
        output: "Success. Updated the following files:\nM sample.txt",
        completedMetadata: {
          files: [{ file: "sample.txt", patch, status: "modified", additions: 1, deletions: 1 }],
          truncated: false,
        },
      },
    );
    expect(item).toMatchObject({
      type: "file_change",
      fileName: "sample.txt",
      operation: "edit",
      diffStr: patch,
      additions: 1,
      deletions: 1,
    });
  });

  it("splits grep output into one result per matched line", () => {
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("grep-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: "grep",
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      {
        name: "grep",
        input: { pattern: "export const \\w+", path: "/repo/src" },
        // Captured from OpenCode 2.4.1.
        output:
          'Found 2 matches\n/repo/src/one.ts:\n  Line 1: export const heading = "intro";\n\n\n/repo/src/two.ts:\n  Line 1: export const second = 2;',
        completedMetadata: undefined,
      },
    );
    expect(item).toMatchObject({
      type: "file_search",
      pattern: "export const \\w+",
      results: [
        { fileName: "/repo/src/one.ts", line: 1, preview: 'export const heading = "intro";' },
        { fileName: "/repo/src/two.ts", line: 1, preview: "export const second = 2;" },
      ],
    });
  });
});

describe("openCodeToolOutput into reportsAppChange", () => {
  const receipt = { appId: "calendar", label: "Moved lunch" };

  it.each([
    {
      name: "a single JSON result with applied true",
      text: JSON.stringify({ applied: true }),
      expected: true,
    },
    {
      name: "a single JSON result with a receipt",
      text: JSON.stringify({ status: "ok", receipt }),
      expected: true,
    },
    { name: "plain prose", text: "Moved lunch to 3 pm.", expected: false },
    {
      name: "an applied false result",
      text: JSON.stringify({ applied: false }),
      expected: false,
    },
    {
      name: "two JSON results in a row",
      text: `${JSON.stringify({ applied: true })}\n${JSON.stringify({ applied: true })}`,
      expected: false,
    },
    {
      name: "an error result",
      text: JSON.stringify({ status: "error", applied: true }),
      expected: false,
    },
    {
      name: "a result waiting for approval",
      text: JSON.stringify({ status: "needs_approval", receipt }),
      expected: false,
    },
  ])(
    "reads $name stored as text as an app change only when it reports one",
    ({ text, expected }) => {
      expect(reportsAppChange(openCodeToolOutput(text))).toBe(expected);
    },
  );

  it("keeps a change reported only in metadata out of the stored output", () => {
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("app-call-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: "t3-code-c26f2f1fb6fbbcc2_agent_native_app_call",
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      {
        name: "t3-code-c26f2f1fb6fbbcc2_agent_native_app_call",
        input: {},
        output: "Done.",
        completedMetadata: { applied: true, receipt },
      },
    );
    expect(item.type).toBe("dynamic_tool");
    const output = item.type === "dynamic_tool" ? item.output : undefined;
    expect(output).toBe("Done.");
    expect(reportsAppChange(output)).toBe(false);
  });
});
