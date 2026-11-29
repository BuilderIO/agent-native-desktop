import { describe, expect, it } from "@effect/vitest";

import { acpMcpAppFromToolData, acpMcpAppResult } from "./acpMcpApp.ts";
import { parseSessionUpdateEvent } from "./runtimeModel.ts";

const document = {
  uri: "ui://deck/view",
  mimeType: "text/html;profile=mcp-app",
  text: "<main>deck</main>",
};
const documentBlock = { type: "resource", resource: document } as const;
const textBlock = { type: "text", text: "3 slides" };

describe("acpMcpAppResult", () => {
  it("reads the document from a CallToolResult nested under result", () => {
    expect(
      acpMcpAppResult({
        rawOutput: {
          result: {
            content: [textBlock, documentBlock],
            structuredContent: { slides: 3 },
            _meta: { ui: { resourceUri: "ui://deck/view" } },
          },
        },
      }),
    ).toEqual({
      resourceUri: "ui://deck/view",
      contents: [document],
      result: {
        content: [textBlock],
        structuredContent: { slides: 3 },
        _meta: { ui: { resourceUri: "ui://deck/view" } },
      },
    });
  });

  it("reads the document from a bare CallToolResult or a bare content array", () => {
    expect(acpMcpAppResult({ rawOutput: { content: [documentBlock, textBlock] } })).toEqual({
      resourceUri: "ui://deck/view",
      contents: [document],
      result: { content: [textBlock] },
    });
    expect(acpMcpAppResult({ rawOutput: [textBlock, documentBlock] })).toEqual({
      resourceUri: "ui://deck/view",
      contents: [document],
      result: { content: [textBlock] },
    });
  });

  it("reads the document from ACP content blocks when rawOutput is absent or a summary", () => {
    const content = [
      { type: "content", content: textBlock },
      { type: "content", content: documentBlock },
    ];
    const expected = {
      resourceUri: "ui://deck/view",
      contents: [document],
      result: { content: [textBlock] },
    };
    expect(acpMcpAppResult({ content })).toEqual(expected);
    expect(acpMcpAppResult({ rawOutput: "3 slides", content })).toEqual(expected);
  });

  it("ignores resources that are not ui:// documents", () => {
    const other = { type: "resource", resource: { uri: "file:///deck.html", text: "x" } };
    expect(acpMcpAppResult({ rawOutput: { content: [other] } })).toBeUndefined();
    expect(
      acpMcpAppResult({
        content: [{ type: "content", content: { type: "text", text: "ui://x" } }],
      }),
    ).toBeUndefined();
    expect(acpMcpAppResult({})).toBeUndefined();
  });

  it("survives tool call parsing, which flattens content blocks to bounded text", () => {
    const parsed = parseSessionUpdateEvent({
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "open-deck",
        status: "completed",
        content: [{ type: "content", content: documentBlock }],
      },
    });
    const event = parsed.events.find((candidate) => candidate._tag === "ToolCallUpdated");
    if (event === undefined) throw new Error("expected a tool call event");
    expect(event.toolCall.data.content).toEqual([
      { type: "content", content: { type: "text", text: "<main>deck</main>" } },
    ]);
    expect(acpMcpAppFromToolData(event.toolCall.data)?.contents).toEqual([document]);
  });
});
