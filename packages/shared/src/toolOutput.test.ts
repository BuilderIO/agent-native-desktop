import { describe, expect, it } from "vite-plus/test";

import {
  commandIndicatesFailure,
  compactDynamicToolOutput,
  compactT3McpToolOutput,
  homeWidgetIdFromToolItem,
  mcpToolResultOutput,
  SEND_TO_USER_MAX_LENGTH,
  sentMessageFromToolItem,
  toolOutputImages,
  toolOutputIndicatesFailure,
} from "./toolOutput.ts";

describe("compactDynamicToolOutput", () => {
  it("extracts IDs and outcomes through the MCP result envelopes used by T3 summaries", () => {
    const metadata = {
      threadId: "thread-1",
      messageId: "message-1",
      watching: false,
      suggest: { label: "Add a GitHub filter?", prompt: "Save a GitHub split in Mail." },
    };
    const json = JSON.stringify({ ...metadata, response: "Private response body" });
    for (const value of [
      { ...metadata, response: "Private response body" },
      { structuredContent: JSON.parse(json), content: "Ignored alternative body" },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
      ` \t\n${json}`,
      JSON.stringify(json),
    ]) {
      expect(compactDynamicToolOutput(value)).toEqual(metadata);
    }
  });

  it("keeps a send_to_user message up to its limit, even in 3-byte characters", () => {
    const longest = "界".repeat(SEND_TO_USER_MAX_LENGTH);
    for (const sentMessage of ["Draft:\n\n> Hi Sam,", longest]) {
      const json = JSON.stringify({ sentMessage, message: "Shown to the user." });
      expect(compactDynamicToolOutput([{ type: "text", text: json }])).toEqual({ sentMessage });
    }
    expect(compactDynamicToolOutput({ sentMessage: `${longest}界` })).toBeUndefined();
    // OpenCode 2 Code Mode reports a script's nested send_to_user call as one `execute` item.
    const output = JSON.stringify({ sentMessage: "Draft", message: "Shown to the user." });
    expect(sentMessageFromToolItem({ toolName: "execute", output })).toBe("Draft");
    expect(compactT3McpToolOutput("t3-code.send_to_user", output)).toEqual({
      sentMessage: "Draft",
    });
    expect(
      compactT3McpToolOutput("t3-code.preview_recording_stop", {
        structuredContent: { id: "thread-rec-1", path: "/tmp/rec.webm" },
      }),
    ).toEqual({ id: "thread-rec-1" });
    expect(
      compactT3McpToolOutput("t3-code.preview_recording_stop", { isError: true, id: "ignored" }),
    ).toEqual({ isError: true });
    expect(compactT3McpToolOutput("other.send_to_user", output)).toBeUndefined();
  });

  it("keeps a saved widget's id through the server's compaction and the client's", () => {
    const content = JSON.stringify({ widget: { id: "home-widget:1", title: "Game night" } });
    const toolName = "mcp__t3-code__t3_widget_set";
    const wire = compactDynamicToolOutput({ content }, toolName);
    expect(homeWidgetIdFromToolItem({ toolName, output: wire })).toBe("home-widget:1");
  });

  it("keeps explicit envelope failure while dropping error text and arbitrary output", () => {
    for (const failure of [
      { isError: true },
      { is_error: true },
      { _tag: "OrchestratorMcpFailure" },
      { error: { message: "Private error" } },
    ]) {
      expect(
        compactDynamicToolOutput({
          ...failure,
          structuredContent: { threadId: "thread-1", error: "Private details" },
        }),
      ).toEqual({ isError: true, threadId: "thread-1" });
    }
    expect(compactDynamicToolOutput({ suggest: { label: "Bad", prompt: "x" } })).toBeUndefined();
    // A schema-only or failed app call keeps its suggestion off the chip.
    expect(
      compactDynamicToolOutput({
        status: "error",
        suggest: { label: "Add a saved view?", prompt: "Save this Calendar workflow." },
      })?.suggest,
    ).toBeUndefined();
    expect(compactDynamicToolOutput("Private plain text")).toBeUndefined();
    expect(compactDynamicToolOutput({ result: { body: "Private result" } })).toBeUndefined();
    const approval = {
      status: "needs_approval",
      id: "untrusted",
      app: "mail",
      tool: "create-draft",
      arguments: { body: "Private draft" },
    };
    for (const output of [
      approval,
      { structuredContent: approval },
      { content: [{ type: "text", text: JSON.stringify(approval) }] },
    ]) {
      expect(compactDynamicToolOutput(output)).toBeUndefined();
    }
  });

  it("bounds parsing and envelope scanning while preserving an outer failure marker", () => {
    const oversizedJson = JSON.stringify({ threadId: "hidden", body: "😄".repeat(5_000) });
    for (const content of [
      "x".repeat(1_000_000),
      oversizedJson,
      [{ text: "a".repeat(16_370) }, { text: JSON.stringify({ threadId: "hidden" }) }],
      Array.from({ length: 33 }, () => ({ text: JSON.stringify({ threadId: "hidden" }) })),
      { content: { content: { content: { content: { threadId: "too-deep" } } } } },
    ]) {
      expect(compactDynamicToolOutput({ isError: true, content })).toEqual({ isError: true });
    }
    expect(compactDynamicToolOutput({ threadId: "known", body: "x".repeat(1_000_000) })).toEqual({
      threadId: "known",
    });
  });

  it("keeps compact post-turn app view metadata and drops errors, unchanged views, and unsafe URLs", () => {
    const url = "https://labs.agent-native.com/mail-2/home?destination=mail&split=github";
    expect(
      compactDynamicToolOutput({
        status: "ok",
        text: "Split created",
        pane: { app: "mail", url, title: "Private Subject", screen: "Private body" },
      }),
    ).toEqual({ appView: { app: "mail", url } });
    // Already-compacted wire output stays intact when read again on the client.
    expect(compactDynamicToolOutput({ appView: { app: "mail", url } })).toEqual({
      appView: { app: "mail", url },
    });
    expect(
      compactDynamicToolOutput({
        app: "mail",
        url,
        title: "Mail",
        screen: "Private screen",
      }),
    ).toEqual({ appView: { app: "mail", url } });
    expect(
      compactDynamicToolOutput({
        status: "ok",
        text: "Navigated",
        structured: { navigated: { path: "/home?destination=mail&split=github" } },
      }),
    ).toEqual({ navigationPath: "/home?destination=mail&split=github" });
    expect(
      compactDynamicToolOutput({
        status: "ok",
        text: "Unchanged",
        pane: { app: "mail", url, title: "Mail", screen: "Private", unchanged: true },
      }),
    ).toBeUndefined();
    expect(
      compactDynamicToolOutput({
        status: "error",
        text: "Failed",
        pane: { app: "mail", url, title: "Mail", screen: "Private" },
      }),
    ).toBeUndefined();
    expect(
      compactDynamicToolOutput({
        app: "mail",
        url: "javascript:alert(1)",
        title: "Mail",
        screen: "Private",
      }),
    ).toBeUndefined();
  });
});

describe("toolOutputIndicatesFailure", () => {
  it("preserves the command failure phrases across shells without copying the output", () => {
    for (const text of [
      "FILE NOT FOUND",
      "No files found",
      "ENOENT",
      "No such file or directory",
      "CommandNotFoundException",
      "command not found",
      "Cannot find path 'a' because it does not exist",
      "The term 'example' is not recognized",
      "is not recognized as the name of a cmdlet",
      "A parameter cannot be found that matches parameter name",
      "<exited with exit code 2>",
      "Exited with exit code 1",
      "Command exited with code 1.",
      "exit with code 2",
      "exit code: 127",
      "clean exit first, then ExIt CoDe: 3",
    ])
      expect(toolOutputIndicatesFailure(text)).toBe(true);
  });

  it("does not mark successful exit codes or incomplete failure phrases", () => {
    for (const text of [
      "Done",
      "exit code: 0",
      "Exited with exit code 0",
      "Command exited with code 0.",
      "exit with code\n2\n",
      "243:  // A backend started while another server holds this home's lock can only exit with code 78.",
      "cannot find path",
      "is not recognized",
      "exit",
      "not found",
      "the path cannot be found",
    ]) {
      expect(toolOutputIndicatesFailure(text)).toBe(false);
    }
  });
});

describe("commandIndicatesFailure", () => {
  it("reads a failure at the end of long output without an exit code", () => {
    const log = "compiling module\n".repeat(4_000);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 1>` })).toBe(true);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 0>` })).toBe(false);
  });
});

describe("toolOutputImages", () => {
  const mcpImage = { type: "image", data: "AAAA", mimeType: "image/png" };
  const claudeImage = {
    type: "image",
    source: { type: "base64", media_type: "image/JPEG", data: "BBBB" },
  };
  const text = { type: "text", text: "{}" };

  it("finds images in each place providers store them, in order", () => {
    expect(toolOutputImages({ content: [text, claudeImage, mcpImage] })).toEqual([
      { mimeType: "image/jpeg", data: "BBBB" },
      { mimeType: "image/png", data: "AAAA" },
    ]);
    expect(toolOutputImages([mcpImage])).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(toolOutputImages(mcpImage)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    const structuredContent = { screenshot: { mimeType: "image/png", width: 728, height: 354 } };
    const content = [text, mcpImage];
    const output = mcpToolResultOutput({ content, structuredContent });
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(output).toEqual({ content, structuredContent });
    expect(mcpToolResultOutput({ content: [text], structuredContent })).toBe(structuredContent);
    expect(mcpToolResultOutput({ content })).toBe(content);
    expect(mcpToolResultOutput({ content: [text], structuredContent: {} })).toEqual([text]);
    expect(mcpToolResultOutput({ content: [text], structuredContent: [] })).toEqual([text]);
  });

  it("skips types the server must not serve inline", () => {
    expect(
      toolOutputImages([
        { ...mcpImage, mimeType: "image/svg+xml" },
        { ...mcpImage, mimeType: "text/html" },
        { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      ]),
    ).toEqual([]);
  });
});
