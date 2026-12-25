// oxlint-disable effecttsgo/node-builtin-import -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { t3CodeOrchestrationSections } from "@t3tools/provider-core/server/orchestrationInstructions";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";

import {
  PI_T3_COMPACTION_EXTENSION_SOURCE,
  PI_T3_COMPACTION_POINT_COMMAND,
  PI_T3_COMPACTION_POINT_STATUS,
  PI_T3_MCP_EXTENSION_SOURCE,
  PI_T3_PREPARED_COMPACTION_COMMAND,
  PI_T3_SERVICE_TIER_COMMAND,
} from "./mcpExtensionSource.ts";
import { loadMcpBridge } from "./mcpBridge.testkit.ts";

type RequestHook = (
  event: { payload: unknown },
  ctx: {
    model: {
      provider: string;
      id?: string;
      api?: string;
      serviceTiers?: ReadonlyArray<{ id: string }>;
    };
  },
) => Record<string, unknown> | undefined;

type CommandHandler = (args: string) => Promise<void>;

interface SkillCommand {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo: { readonly path: string };
}

type InputHook = (
  event: { text: string; images?: ReadonlyArray<unknown> },
  ctx: { ui: { notify: (message: string, level: string) => void } },
) => Promise<{ action: string; text: string; images?: ReadonlyArray<unknown> } | undefined>;

async function loadHooks(
  commands: ReadonlyArray<SkillCommand> = [],
  argv: ReadonlyArray<string> = [],
  toolPolicy?: {
    mode: string;
    cwd: string;
    tools: ReadonlyArray<{ name: string; sourceInfo?: { source: string; path: string } }>;
    fs: {
      realpath: (path: string) => Promise<string>;
      lstat: (path: string) => Promise<object>;
      stat: (path: string) => Promise<{
        isFile: () => boolean;
        nlink: number;
        isDirectory: () => boolean;
      }>;
    };
  },
) {
  const handlers = new Map<string, unknown>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: {
      env: toolPolicy ? { T3_PI_RUNTIME_MODE: toolPolicy.mode } : {},
      argv,
      platform: NodePath.sep === "\\" ? "win32" : "posix",
      cwd: () => toolPolicy?.cwd,
    },
    Buffer,
    NodeFSP: toolPolicy?.fs ?? NodeFSP,
    NodePath,
    stripFrontmatter: (content: string) => content,
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: () => {},
      getCommands: () => commands,
      getAllTools: () => toolPolicy?.tools,
    },
  });
  return handlers;
}

describe("Pi orchestration prompt section", () => {
  it("names the registered Pi tools in workspace instructions without altering the app tag", async () => {
    const { handlers } = await loadMcpBridge();
    const result = await handlers.get("before_agent_start")!(
      { systemPrompt: "base" },
      { ui: { notify: assert.fail } },
    );
    const prompt = result!.systemPrompt;
    assert.include(prompt, "<agent_native_apps>");
    assert.include(prompt, "</agent_native_apps>");
    for (const name of [
      "agent_native_app_call",
      "agent_native_app_tools",
      "agent_native_app_open",
    ]) {
      assert.include(prompt, "mcp__t3-code__" + name);
      assert.notInclude(prompt, " " + name);
    }
  });

  it("reads fresh per-session app context into both prompt paths", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-app-context-"));
    const file = NodePath.join(directory, "apps.txt");
    try {
      const bridge = await loadMcpBridge({ workspaceAppsFile: file });
      const hook = bridge.handlers.get("before_agent_start") as (
        event: { systemPrompt: string; systemPromptOptions?: { sections: Record<string, string> } },
        ctx: object,
      ) => Promise<{ systemPrompt: string } | undefined>;
      await NodeFSP.writeFile(file, "mail (Mail)");
      assert.include((await hook({ systemPrompt: "base" }, {}))!.systemPrompt, "mail (Mail)");
      await NodeFSP.writeFile(file, "calendar (Calendar)");
      const sections: Record<string, string> = {};
      await hook({ systemPrompt: "base", systemPromptOptions: { sections } }, {});
      assert.include(sections.t3_code_orchestration!, "calendar (Calendar)");
      assert.notInclude(sections.t3_code_orchestration!, "mail (Mail)");
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: "on Pi builds without prompt sections",
      events: [
        { systemPrompt: "base" },
        { systemPrompt: "base", systemPromptOptions: {} },
        { systemPrompt: "base", systemPromptOptions: { sections: null } },
      ],
    },
  ])("appends guidance $name", async ({ events }) => {
    const bridge = await loadMcpBridge({ browserToolsAvailable: true });
    const hook = bridge.handlers.get("before_agent_start")!;
    for (const event of events) {
      const result = await hook(event, { ui: { notify: assert.fail } });
      assert.isDefined(result);
      assert.isTrue(result!.systemPrompt.startsWith(`${event.systemPrompt}\n\n`));
      assert.include(result!.systemPrompt, "orchestrator_capabilities");
      assert.include(result!.systemPrompt, PULL_REQUEST_LINKING_INSTRUCTIONS);
      assert.include(result!.systemPrompt, "## Agent-Native browser");
      const withoutBrowser = await loadMcpBridge();
      assert.notInclude(
        (await withoutBrowser.handlers.get("before_agent_start")!(event, {
          ui: { notify: assert.fail },
        }))!.systemPrompt,
        "## Agent-Native browser",
      );
      const sections = {};
      await hook(
        { systemPrompt: "base", systemPromptOptions: { sections } },
        { ui: { notify: assert.fail } },
      );
      assert.include(JSON.stringify(sections), "## Agent-Native browser");
    }
  });

  it("routes delegation according to the active Pi tools on each turn", async () => {
    const bridge = await loadMcpBridge({ activatesOnRegistration: true });
    const sections: Record<string, string> = {};
    const start = () =>
      bridge.handlers.get("before_agent_start")!(
        { systemPrompt: "base", systemPromptOptions: { sections } },
        { ui: { notify: assert.fail } },
      );
    assert.isUndefined(await start());
    assert.include(sections.t3_code_orchestration, t3CodeOrchestrationSections(false)[0]!);
    assert.include(sections.t3_code_orchestration, PULL_REQUEST_LINKING_INSTRUCTIONS);

    bridge.restoreActiveTools([...bridge.getActiveTools(), "subagent"]);
    await start();
    assert.include(sections.t3_code_orchestration, t3CodeOrchestrationSections(true)[0]!);
  });

  it("shares one cached system prefix between threads in different folders", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-cache-prefix-"));
    const marker = { type: "ephemeral" };
    const identity = { type: "text", text: "identity", cache_control: marker };
    const requestSystem = async (cwd: string, apps: string) => {
      const workspaceAppsFile = NodePath.join(directory, "apps.txt");
      await NodeFSP.writeFile(workspaceAppsFile, apps);
      const { handlers } = await loadMcpBridge({ workspaceAppsFile });
      const sections: Record<string, string> = {};
      await handlers.get("before_agent_start")!(
        { systemPrompt: "", systemPromptOptions: { cwd, sections } },
        { ui: { notify: assert.fail } },
      );
      // Pi 1.8 renders its own cwd section first; a custom section of that name replaces it in place.
      const text = [
        "preamble",
        ...Object.entries({ cwd, ...sections }).map(
          ([name, content]) => `<${name}>\n${content}\n</${name}>`,
        ),
      ].join("\n\n");
      const request = handlers.get("before_provider_request") as unknown as RequestHook;
      const payload = {
        system: [identity, { type: "text", text, cache_control: marker }],
      };
      const system = request({ payload }, { model: { provider: "builder" } })?.system as Array<{
        text: string;
        cache_control?: unknown;
      }>;
      assert.equal(
        system
          .slice(1)
          .map((block) => block.text)
          .join(""),
        text,
      );
      return system;
    };
    try {
      const first = await requestSystem("/scratch/2026-12-07-first", "mail (Mail)");
      const second = await requestSystem("C:\\scratch\\second", "calendar (Calendar)");
      assert.deepEqual(first.slice(0, 2), second.slice(0, 2));
      assert.isTrue(first[1]!.text.endsWith(PULL_REQUEST_LINKING_INSTRUCTIONS));
      assert.deepEqual(
        first.map((block) => block.cache_control),
        [marker, marker, undefined],
      );
      assert.include(first[2]!.text, "mail (Mail)");
      assert.include(first[2]!.text, "Current working directory: /scratch/2026-12-07-first\n");
      assert.include(second[2]!.text, "Current working directory: C:/scratch/second\n");
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });
});

describe("Pi image media types", () => {
  it("relabels a mislabelled image already in history before each model call", async () => {
    const handlers = (await loadHooks()) as Map<
      string,
      (event: {
        messages: ReadonlyArray<unknown>;
      }) => { messages: ReadonlyArray<unknown> } | undefined
    >;
    const png = "iVBORw0KGgoAAAANSUhEUg==";
    const jpeg = "/9j/4AAQSkZJRg==";
    const history = [
      {
        role: "user",
        content: [
          { type: "text", text: "What colours are in this image?" },
          { type: "image", data: png, mimeType: "image/jpeg" },
          { type: "image", data: jpeg, mimeType: "image/jpeg" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Provider error" }] },
      { role: "user", content: [{ type: "text", text: "Say hi." }] },
    ];

    const result = handlers.get("context")!({ messages: history });

    assert.deepEqual(result?.messages, [
      {
        role: "user",
        content: [
          { type: "text", text: "What colours are in this image?" },
          { type: "image", data: png, mimeType: "image/png" },
          { type: "image", data: jpeg, mimeType: "image/jpeg" },
        ],
      },
      history[1],
      history[2],
    ]);
    assert.isUndefined(handlers.get("context")!({ messages: [history[1], history[2]] }));
  });
});

describe("Pi MCP tool results", () => {
  it("shows how to append tasks only after a successful Docs page read", async () => {
    const read = { app: "content", tool: "get-content-page", arguments: { pageId: "notes" } };
    const execute = async (input: Record<string, unknown>, status: string, isError = false) => {
      const result = {
        content: [{ type: "text", text: "Page result" }],
        structuredContent: { status },
        isError,
      };
      const bridge = await loadMcpBridge({
        modern: true,
        result,
        extraTools: [{ name: "agent_native_app_call", description: "Call an app tool." }],
      });
      const tool = bridge.tools.find(
        (entry) => entry.name === "mcp__t3-code__agent_native_app_call",
      )!;
      const output = await tool.execute("page", input);
      assert.deepEqual(output.structuredContent, result);
      assert.deepEqual(output.content[0], result.content[0]);
      return output.content.slice(1);
    };
    const help = await execute(read, "ok");
    assert.lengthOf(help, 1);
    assert.include(help[0]?.text ?? "", "mcp__t3-code__agent_native_app_call");
    assert.include(help[0]?.text ?? "", '"tool":"append-content-checklist"');
    assert.include(help[0]?.text ?? "", "expectedBodyRevision");
    assert.deepEqual(await execute(read, "needs_approval"), []);
    assert.deepEqual(await execute(read, "error"), []);
    assert.deepEqual(await execute(read, "ok", true), []);
    assert.deepEqual(await execute({ ...read, app: "other" }, "ok"), []);
    assert.deepEqual(await execute({ ...read, tool: "append-content-checklist" }, "ok"), []);
  });

  it("returns mixed screenshot blocks and typed script output without repeating structured text", async () => {
    const content = [
      { type: "text", text: "Browser screenshot" },
      { type: "image", data: "AAAA", mimeType: "image/png", _meta: { private: true } },
      { type: "text", text: "Screenshot captured" },
    ] as const;
    const result = { content, structuredContent: { count: 2 }, _meta: { private: true } };
    const bridge = await loadMcpBridge({ modern: true, result });
    const tool = bridge.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot")!;
    const output = await tool.execute("snapshot", {});
    assert.deepEqual(output.content, [
      content[0],
      { type: "image", data: "AAAA", mimeType: "image/png" },
      content[2],
    ]);
    assert.deepEqual(output.structuredContent, { content, structuredContent: { count: 2 } });
    assert.deepEqual(tool.outputSchema, {
      type: "object",
      properties: {
        content: { type: "array", items: { type: "object" } },
        structuredContent: { type: "object", properties: { count: { type: "number" } } },
        isError: { type: "boolean" },
        _meta: { type: "object" },
      },
      required: ["content"],
    });
  });

  it.each([true])("preserves image-only results and error status, isError=%s", async (isError) => {
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    const result = { content: [image], isError };
    const bridge = await loadMcpBridge({ result });
    const output = await bridge.tools[0]!.execute("image", {});
    assert.deepEqual(output.content[0], image);
    assert.equal(output.content.length, isError ? 2 : 1);
    if (isError) assert.include(output.content[1]?.text ?? "", "returned an error");
    assert.equal(output.isError, isError ? true : undefined);
    assert.deepEqual(output.structuredContent, result);
  });

  it("gives the model an app call's payload once, from content alone", async () => {
    const structuredContent = {
      status: "ok",
      text: "",
      structured: { events: [{ id: "event-1" }] },
    };
    const content = [{ type: "text", text: JSON.stringify(structuredContent) }];
    const bridge = await loadMcpBridge({ result: { content, structuredContent } });
    const output = await bridge.tools[0]!.execute("app-call", {});
    assert.deepEqual(output.content, content);
  });

  it("uses structured output as model text when content is empty", async () => {
    const result = { content: [], structuredContent: { count: 2 } };
    const bridge = await loadMcpBridge({ result });
    const output = await bridge.tools[0]!.execute("structured", {});
    assert.deepEqual(output.content, [{ type: "text", text: '{"count":2}' }]);
    assert.deepEqual(output.structuredContent, result);
  });
});

describe("Pi MCP tool exposure", () => {
  const discoveryContext = {
    model: { api: "anthropic-messages" },
    ui: { notify: () => undefined },
  };

  it.each(["editor", "t3"])(
    "routes %s source edits to files even on the eager loadout",
    async (sourceWorkspace) => {
      const appTools = [
        "agent_native_apps",
        "agent_native_app_open",
        "agent_native_app_tools",
        "agent_native_app_call",
        "agent_native_tool_search",
        "agent_native_create_content",
        "agent_native_edit_selection",
        "custom_app_prepare",
      ];
      const bridge = await loadMcpBridge({
        sourceWorkspace,
        localTools: ["read", "ls", "grep"].map((name) => ({
          name,
          sourceInfo: { source: "builtin", path: "builtin:" + name },
        })),
        workspaceAppsFile: "/must-not-read/workspace-apps.txt",
        modern: true,
        activatesOnRegistration: true,
        toolSearchAvailable: true,
        extraTools: [...appTools, "agent_native_screenshot"].map((name) => ({
          name,
          description: name,
        })),
        runtimeMode: "approval-required",
      });
      const ctx = { ...discoveryContext, model: { api: "openai-completions" } };
      const sections = { cwd: "/checkout" };
      const start = bridge.handlers.get("before_agent_start")!;
      await start({ systemPrompt: "base", systemPromptOptions: { sections } }, ctx);
      const prompt = (await start({ systemPrompt: "base" }, ctx))!.systemPrompt;
      for (const instructions of [Object.values(sections).join(" "), prompt]) {
        assert.notInclude(instructions, "agent_native_app_open");
        assert.notInclude(instructions, "<agent_native_apps>");
        assert.include(instructions, ".agent-native-mod-guide.md");
        if (sourceWorkspace === "t3") assert.include(instructions, "apps/web/src/");
        assert.include(instructions, PULL_REQUEST_LINKING_INSTRUCTIONS);
      }
      assert.includeMembers(bridge.getActiveTools(), ["read", "ls", "grep"]);
      assert.include(bridge.declaredTools(), "mcp__t3-code__orchestrator_capabilities");
      assert.include(bridge.declaredTools(), "mcp__t3-code__agent_native_screenshot");
      for (const tool of bridge.tools) {
        assert.isFalse(
          appTools.some((app) => tool.name.endsWith("__" + app)),
          tool.name,
        );
      }
      for (const prefix of ["mcp__t3-code__", "mcp__t3_code__"]) {
        const attempt = await bridge.callModelTool(prefix + "agent_native_app_open", {
          app: "excalidraw",
        });
        assert.isTrue(attempt.isError);
      }
      assert.isFalse(bridge.requests.some((request) => request.method === "tools/call"));
      const gate = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: () => Promise<boolean> } },
      ) => Promise<{ block: true } | undefined>;
      await using tmp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "pi-source-"),
      );
      const cwd = NodePath.join(tmp.path, "workspace");
      await NodeFSP.mkdir(NodePath.join(cwd, "src"), { recursive: true });
      await NodeFSP.symlink(tmp.path, NodePath.join(cwd, "link"), "junction");
      const decline = { cwd, ui: { confirm: async () => false } };
      assert.isUndefined(await gate({ toolName: "read", input: {} }, decline));
      for (const toolName of ["ls", "grep"]) {
        assert.isUndefined(await gate({ toolName, input: {} }, decline));
        assert.isUndefined(await gate({ toolName, input: { path: "src" } }, decline));
        for (const path of ["..", "link", "~", "@/"]) {
          assert.isTrue((await gate({ toolName, input: { path } }, decline))?.block);
        }
      }
      for (const toolName of ["bash", "edit", "write"]) {
        assert.isTrue((await gate({ toolName, input: {} }, decline))?.block);
      }
    },
  );

  it("distinguishes read, write, missing-file, and non-ASCII path approvals in managed source workspaces", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "pi-source-controls-"),
    );
    const cwd = NodePath.join(tmp.path, "workspace");
    await NodeFSP.mkdir(NodePath.join(cwd, "src", "café"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(cwd, "src", "données"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(cwd, "src", "app.ts"), "export const x = 1;\n");
    await NodeFSP.writeFile(
      NodePath.join(cwd, "src", "café", "日本語.ts"),
      "export const unicode = 'こんにちは';\n",
    );
    await NodeFSP.writeFile(
      NodePath.join(cwd, "src", "données", "résumé.ts"),
      "export const accent = 'résumé';\n",
    );
    await NodeFSP.symlink(tmp.path, NodePath.join(cwd, "link"), "junction");
    await NodeFSP.symlink(
      NodePath.join(tmp.path, "never-created"),
      NodePath.join(cwd, "broken-link"),
    );

    const openGate = async (runtimeMode: "approval-required" | "auto-accept-edits") => {
      const bridge = await loadMcpBridge({
        sourceWorkspace: "editor",
        cwd,
        localTools: ["read", "ls", "grep", "edit", "write"].map((name) => ({
          name,
          sourceInfo: { source: "builtin", path: "builtin:" + name },
        })),
        modern: true,
        activatesOnRegistration: true,
        runtimeMode,
      });
      return bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { cwd: string; ui: { confirm: (title: string) => Promise<boolean> } },
      ) => Promise<{ block: true; reason: string } | undefined>;
    };

    const approvalGate = await openGate("approval-required");
    const prompts: string[] = [];
    const ctx = (answer: boolean) => ({
      cwd,
      ui: {
        confirm: async (title: string) => {
          prompts.push(title);
          return answer;
        },
      },
    });

    // In-checkout reads, non-ASCII paths, and plain missing paths never prompt.
    const allowedPaths = [
      undefined,
      "",
      ".",
      "src",
      "src/app.ts",
      "src/café",
      "src/café/日本語.ts",
      "src/does-not-exist.ts",
      "missing/nested/file.ts",
      "src/café/missing-日本語.ts",
      NodePath.join(cwd, "src", "missing.ts"),
      ...(HostProcess.Platform.defaultValue() === "darwin"
        ? ["src/donne\u0301es", "src/donne\u0301es/missing.ts"]
        : []),
    ];
    for (const path of allowedPaths) {
      const input = path === undefined ? {} : { path };
      assert.isUndefined(await approvalGate({ toolName: "read", input }, ctx(false)), String(path));
      assert.isUndefined(await approvalGate({ toolName: "ls", input }, ctx(false)), String(path));
      assert.isUndefined(await approvalGate({ toolName: "grep", input }, ctx(false)), String(path));
    }
    assert.deepEqual(prompts, []);

    // Escaping, dangling-symlink, special-prefix, non-dir, and Unicode-space paths still prompt.
    const gatedPaths = [
      "..",
      "../missing.ts",
      "link",
      "link/missing.ts",
      "link/../src/missing.ts",
      `${cwd}/link/../src/missing.ts`,
      "broken-link",
      "broken-link/child",
      "~",
      "~/missing.ts",
      "@/src",
      "file:///tmp/missing",
      "src/app.ts/child",
      "src/foo\u00A0bar.ts",
      "src/foo\u202Fbar.ts",
      "src/foo\tbar.ts",
    ];
    for (const toolName of ["ls", "grep"]) {
      for (const path of gatedPaths) {
        prompts.length = 0;
        const result = await approvalGate({ toolName, input: { path } }, ctx(false));
        assert.isTrue(result?.block, `${toolName} should block ${JSON.stringify(path)}`);
        assert.deepEqual(prompts, [`Allow ${toolName}?`]);
      }
    }

    // Writes and shell commands require approval in approval-required mode; approving permits them.
    for (const toolName of ["edit", "write", "bash"]) {
      prompts.length = 0;
      const declined = await approvalGate({ toolName, input: { path: "src/app.ts" } }, ctx(false));
      assert.isTrue(declined?.block);
      assert.deepEqual(prompts, [`Allow ${toolName}?`]);

      prompts.length = 0;
      const approved = await approvalGate({ toolName, input: { path: "src/app.ts" } }, ctx(true));
      assert.isUndefined(approved);
      assert.deepEqual(prompts, [`Allow ${toolName}?`]);
    }

    // auto-accept-edits skips edit/write approvals while still gating bash and escaped searches.
    const autoEditGate = await openGate("auto-accept-edits");
    prompts.length = 0;
    for (const toolName of ["read", "ls", "grep", "edit", "write"]) {
      assert.isUndefined(
        await autoEditGate({ toolName, input: { path: "src/app.ts" } }, ctx(false)),
      );
    }
    assert.deepEqual(prompts, []);
    assert.isTrue(
      (await autoEditGate({ toolName: "bash", input: { command: "ls" } }, ctx(false)))?.block,
    );
    assert.isTrue(
      (await autoEditGate({ toolName: "grep", input: { path: "link/missing.ts" } }, ctx(false)))
        ?.block,
    );
    assert.deepEqual(prompts, ["Allow bash?", "Allow grep?"]);
  });

  it("leaves disabled and replaced source search tools inactive", async () => {
    const bridge = await loadMcpBridge({
      sourceWorkspace: "editor",
      modern: true,
      localTools: [{ name: "ls", sourceInfo: { path: "/extension.ts" } }],
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    assert.notInclude(bridge.getActiveTools(), "ls");
    assert.notInclude(bridge.getActiveTools(), "grep");
  });

  it("activates builtin source search tools even without MCP credentials", async () => {
    const bridge = await loadMcpBridge({
      sourceWorkspace: "editor",
      withoutMcp: true,
      localTools: [
        { name: "ls", sourceInfo: { path: "builtin:ls" } },
        { name: "grep", sourceInfo: { path: "builtin:grep" } },
      ],
    });
    const notices: string[] = [];
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { ui: { notify: (message) => notices.push(message) } },
    );
    assert.includeMembers(bridge.getActiveTools(), ["read", "ls", "grep"]);
    assert.lengthOf(notices, 1);
    bridge.restoreActiveTools(["read"]);
    await bridge.handlers.get("session_tree")!({ systemPrompt: "" }, discoveryContext);
    assert.includeMembers(bridge.getActiveTools(), ["read", "ls", "grep"]);
  });

  it("keeps orchestration direct and optional bridge tools discoverable on modern Pi", async () => {
    const bridge = await loadMcpBridge({
      localTools: [{ name: "ls", sourceInfo: { path: "builtin:ls" } }],
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    const start = bridge.handlers.get("before_agent_start");
    assert.isDefined(start);
    const prompt = await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
    assert.include(prompt?.systemPrompt ?? "", "orchestrator_capabilities");
    assert.equal(bridge.servers.length, 0);
    assert.equal(bridge.tools.length, 8);
    const aliases = [
      "mcp__t3_code__orchestrator_capabilities",
      "mcp__t3_code__delegate_task",
      "mcp__t3_code__task_status",
      "mcp__t3_code__preview_snapshot",
    ];
    const publicDirect = [
      "mcp__t3-code__orchestrator_capabilities",
      "mcp__t3-code__delegate_task",
      "mcp__t3-code__task_status",
    ];
    assert.sameMembers(bridge.getActiveTools(), [
      "read",
      "tool_search",
      ...publicDirect,
      "mcp__t3_code__preview_snapshot",
    ]);
    assert.deepEqual(bridge.declaredTools(), publicDirect);
    assert.deepEqual(
      bridge.tools
        .filter((tool) => tool.name.startsWith("mcp__t3-code__"))
        .map((tool) => [tool.name, tool.exposure]),
      [
        ["mcp__t3-code__orchestrator_capabilities", "direct"],
        ["mcp__t3-code__delegate_task", "direct"],
        ["mcp__t3-code__task_status", "direct"],
        ["mcp__t3-code__preview_snapshot", "deferred"],
      ],
    );
    assert.deepEqual(
      bridge.tools
        .filter((tool) => tool.name.startsWith("mcp__t3_code__"))
        .map((tool) => [tool.name, tool.exposure]),
      aliases.map((name) => [name, "model-only"]),
    );
    const result = await bridge.tools
      .find((tool) => tool.name === "mcp__t3-code__preview_snapshot")!
      .execute("call-1", { depth: 2 });
    assert.equal(result.content[0]?.text, "browser snapshot");
    assert.equal(bridge.requests.at(-1)?.method, "tools/call");
  });

  it.each(["agent_native_app_get", "app_install_mod"])(
    "exposes only the requested Store tool on Ollama and keeps approval for %s",
    async (tool) => {
      const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-install-"));
      try {
        const workspaceAppsFile = NodePath.join(directory, "apps.txt");
        const bridge = await loadMcpBridge({
          modern: true,
          runtimeMode: "approval-required",
          toolSearchAvailable: true,
          activatesOnRegistration: true,
          workspaceAppsFile,
          extraTools: ["agent_native_app_get", "app_install_mod", "agent_native_app_tools"].map(
            (name) => ({ name, description: name }),
          ),
        });
        const ctx = {
          model: { api: "openai-completions", provider: "ollama" },
          ui: { notify: assert.fail },
        };
        const start = bridge.handlers.get("before_agent_start")!;
        const call = bridge.handlers.get("tool_call") as unknown as (
          event: { toolName: string; input: unknown },
          ctx: { ui: { confirm: () => Promise<boolean> } },
        ) => Promise<{ block: boolean; reason: string } | undefined>;
        const name = "mcp__t3-code__" + tool;
        const args =
          tool === "app_install_mod"
            ? { app: "canvas", mods: ["notes"] }
            : { app: "canvas", action: "get" };
        const gate = (toolName: string, allow: boolean) =>
          call({ toolName, input: args }, { ui: { confirm: async () => allow } });
        await bridge.handlers.get("session_start")!({ systemPrompt: "" }, ctx);
        const original = bridge.declaredTools();
        assert.notInclude(original, name);
        await NodeFSP.writeFile(workspaceAppsFile, "<store_install>" + tool + "</store_install>");
        const prompt = await start({ systemPrompt: "" }, ctx);
        assert.include(prompt!.systemPrompt, name);
        assert.sameMembers(bridge.declaredTools(), [...original, name]);
        const lookup = "mcp__t3-code__agent_native_app_tools";
        assert.include((await gate(lookup, true))!.reason, name);
        assert.isUndefined(await gate(lookup, true));
        assert.isTrue((await gate(name, false))?.block);
        assert.notEqual(bridge.requests.at(-1)?.method, "tools/call");
        await start({ systemPrompt: "" }, ctx);
        assert.isUndefined(await gate(name, true));
        await bridge.callModelTool(tool, args);
        assert.deepInclude(JSON.parse(JSON.stringify(bridge.requests.at(-1))).params, {
          name: tool,
          arguments: args,
        });
        assert.isUndefined(await gate(lookup, true));
        await NodeFSP.writeFile(workspaceAppsFile, "");
        await start({ systemPrompt: "" }, ctx);
        assert.sameMembers(bridge.declaredTools(), original);
        assert.isTrue((await bridge.callModelTool(tool, args)).isError);
      } finally {
        await NodeFSP.rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("lets the Get click approve only its own installer call", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-install-"));
    try {
      const storeInstallFile = NodePath.join(directory, "install.json");
      const bridge = await loadMcpBridge({
        runtimeMode: "approval-required",
        storeInstallFile,
        extraTools: ["agent_native_app_get", "app_install_mod"].map((name) => ({
          name,
          description: name,
        })),
      });
      const ctx = {
        model: { api: "openai-completions", provider: "openai" },
        ui: { notify: assert.fail },
      };
      const start = bridge.handlers.get("before_agent_start")!;
      const call = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: () => Promise<boolean> } },
      ) => Promise<{ block: boolean } | undefined>;
      const asks = async (toolName: string, input: unknown) => {
        let asked = false;
        await call({ toolName, input }, { ui: { confirm: async () => (asked = true) } });
        return asked;
      };
      await NodeFSP.writeFile(storeInstallFile, "");
      await bridge.handlers.get("session_start")!({ systemPrompt: "" }, ctx);
      const get = "mcp__t3-code__agent_native_app_get";
      const mods = "mcp__t3-code__app_install_mod";
      const canvas = { app: "canvas", action: "get" };
      await start({ systemPrompt: "" }, ctx);
      assert.isTrue(await asks(get, canvas));

      await NodeFSP.writeFile(
        storeInstallFile,
        JSON.stringify({ tool: "agent_native_app_get", input: canvas }),
      );
      await start({ systemPrompt: "" }, ctx);
      assert.isFalse(await asks(get, canvas));
      assert.isTrue(await asks(get, { app: "notes", action: "get" }));
      assert.isTrue(await asks(get, { app: "canvas", action: "open" }));
      assert.isTrue(await asks(get, { ...canvas, force: true }));
      assert.isTrue(await asks(mods, { app: "canvas", mods: ["notes"] }));
      assert.isTrue(await asks("bash", canvas));

      await NodeFSP.writeFile(
        storeInstallFile,
        JSON.stringify({ tool: "app_install_mod", input: { app: "canvas", mods: ["notes"] } }),
      );
      await start({ systemPrompt: "" }, ctx);
      assert.isFalse(await asks(mods, { app: "canvas", mods: ["notes"] }));
      assert.isTrue(await asks(mods, { app: "canvas", mods: ["notes", "extra"] }));
      assert.isTrue(await asks(get, canvas));

      await NodeFSP.writeFile(storeInstallFile, "");
      await start({ systemPrompt: "" }, ctx);
      assert.isTrue(await asks(mods, { app: "canvas", mods: ["notes"] }));
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    "keeps workspace tools direct on Ollama with built-in search %s",
    async (toolSearchAvailable) => {
      const bridge = await loadMcpBridge({
        modern: true,
        toolSearchAvailable,
        activatesOnRegistration: true,
        extraTools: [
          { name: "agent_native_app_call", description: "Call an app tool." },
          { name: "agent_native_screenshot", description: "Capture the app." },
          { name: "agent_native_create_content", description: "Create content." },
          { name: "agent_native_edit_selection", description: "Edit a selection." },
        ],
      });
      const ctx = {
        model: { api: "openai-completions", provider: "ollama" },
        ui: { notify: assert.fail },
      };
      await bridge.handlers.get("session_start")!({ systemPrompt: "" }, ctx);
      assert.include(bridge.declaredTools(), "mcp__t3-code__agent_native_app_call");
      assert.include(bridge.declaredTools(), "mcp__t3-code__agent_native_screenshot");
      assert.include(bridge.declaredTools(), "mcp__t3-code__agent_native_create_content");
      const edit = "mcp__t3-code__agent_native_edit_selection";
      assert.include(bridge.declaredTools(), edit);
      const args = { target: "12345678-abcd-4000-8012-123456789012", fill: "#800080" };
      await bridge.callModelTool(edit, args);
      assert.deepInclude(JSON.parse(JSON.stringify(bridge.requests.at(-1))).params, {
        name: "agent_native_edit_selection",
        arguments: args,
      });
      // The side chat's app-view note uses the unprefixed name.
      const create = "agent_native_create_content";
      const batch = {
        target: args.target,
        elements: [
          { type: "frame", name: "Home", x: 0, y: 0, width: 390, height: 844, color: "#ffffff" },
        ],
      };
      await bridge.callModelTool(create, batch);
      assert.deepInclude(JSON.parse(JSON.stringify(bridge.requests.at(-1))).params, {
        name: create,
        arguments: batch,
      });
      assert.equal(bridge.getActiveTools().includes("tool_search"), toolSearchAvailable);
      assert.equal(
        bridge.declaredTools().includes("mcp__t3-code__preview_snapshot"),
        !toolSearchAvailable,
      );
    },
  );

  it("does not redirect a local, inactive or replaced creation tool", async () => {
    const name = "agent_native_create_content";
    const full = "mcp__t3-code__" + name;
    for (const scenario of ["local", "inactive", "replaced"]) {
      const bridge = await loadMcpBridge({
        modern: true,
        activatesOnRegistration: true,
        extraTools: [{ name, description: "Create content." }],
        localTools: scenario === "local" ? [{ name, sourceInfo: { path: "/extension.ts" } }] : [],
      });
      await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
      assert.include(bridge.getActiveTools(), full);
      if (scenario === "inactive") bridge.restoreActiveTools(["read"]);
      if (scenario === "replaced") bridge.setBridgeSourcePath("/extension.ts");
      await bridge.callModelTool(name, {});
      assert.isFalse(bridge.requests.some((request) => request.method === "tools/call"));
    }
  });

  it("keeps the T3 catalog deferred on completion models whose context cannot hold it", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
    });
    const event = { systemPrompt: "" };
    const small = {
      model: { api: "openai-completions", contextWindow: 64 },
      ui: { notify: assert.fail },
    };
    await bridge.handlers.get("session_start")!(event, small);
    assert.notInclude(bridge.getActiveTools(), "mcp__t3-code__preview_snapshot");
    assert.include(bridge.getActiveTools(), "tool_search");
    const large = {
      model: { api: "openai-completions", contextWindow: 1_000_000 },
      ui: { notify: assert.fail },
    };
    await bridge.handlers.get("model_select")!(event, large);
    assert.include(bridge.getActiveTools(), "mcp__t3-code__preview_snapshot");
  });

  it("restores gateway declarations after model switches and older tree loadouts without excluded tools", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name !== "mcp__t3-code__delegate_task",
      activatesOnRegistration: true,
    });
    const event = { systemPrompt: "" };
    const gatewayContext = { model: { api: "openai-completions" }, ui: { notify: assert.fail } };
    await bridge.handlers.get("session_start")!(event, gatewayContext);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    await bridge.handlers.get("before_agent_start")!(event, discoveryContext);
    assert.notInclude(bridge.declaredTools(), "mcp__t3-code__preview_snapshot");
    assert.notInclude(bridge.getActiveTools(), "mcp__t3_code__delegate_task");
    const alias = "mcp__t3_code__preview_snapshot";
    assert.include(bridge.getActiveTools(), alias);
    await bridge.handlers.get("model_select")!(event, gatewayContext);
    assert.notInclude(bridge.getActiveTools(), alias);
    // Pi projects historical additions and removals through the current loadout.
    assert.deepEqual(bridge.projectDeclarations([alias, "mcp__t3-code__preview_snapshot"]), [
      "mcp__t3-code__preview_snapshot",
    ]);
    bridge.restoreActiveTools(["read", "mcp__t3-code__task_status"]);
    await bridge.handlers.get("session_tree")!(event, gatewayContext);
    assert.deepEqual(bridge.getActiveTools(), [
      "read",
      "mcp__t3-code__task_status",
      "tool_search",
      "mcp__t3-code__orchestrator_capabilities",
      "mcp__t3-code__preview_snapshot",
    ]);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    assert.equal(
      bridge.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot")?.exposure,
      "deferred",
    );
    assert.include(bridge.getActiveTools(), "mcp__t3-code__preview_snapshot");
  });

  it("keeps Pi's canonical MCP tool names callable by the model without declaring them twice", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
    });
    const canonicalNames = [
      "mcp__t3_code__orchestrator_capabilities",
      "mcp__t3_code__delegate_task",
      "mcp__t3_code__task_status",
      "mcp__t3_code__preview_snapshot",
    ];
    const unreachableCanonicalNames = async () => {
      const unreachable: string[] = [];
      for (const name of canonicalNames) {
        const result = await bridge.callModelTool(name, {});
        if (result.isError === true) unreachable.push(name);
      }
      return unreachable;
    };
    const declaredCanonicalNames = () =>
      bridge.declaredTools().filter((name) => name.startsWith("mcp__t3_code__"));
    const event = { systemPrompt: "" };

    await bridge.handlers.get("session_start")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableCanonicalNames(),
      [],
      "model calls to these names fail with Tool not found after session start",
    );
    assert.deepEqual(declaredCanonicalNames(), [], "declared twice after session start");
    assert.equal(bridge.requests.at(-1)?.method, "tools/call");

    bridge.restoreActiveTools([
      "read",
      "mcp__t3-code__orchestrator_capabilities",
      "mcp__t3-code__delegate_task",
      "mcp__t3-code__task_status",
    ]);
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableCanonicalNames(),
      [],
      "model calls to these names fail with Tool not found after an older tree loadout",
    );
    assert.deepEqual(declaredCanonicalNames(), [], "declared twice after an older tree loadout");
    assert.isFalse(
      bridge.callableTools().some((name) => name.startsWith("mcp__t3_code__")),
      "aliases duplicate the codemode catalog",
    );

    const requestCount = bridge.requests.length;
    bridge.restoreActiveTools(
      bridge.getActiveTools().filter((name) => name !== "mcp__t3-code__delegate_task"),
    );
    const late = await bridge.callModelTool("mcp__t3_code__delegate_task", {});
    assert.isTrue(late.isError, "an alias runs after its public tool was switched off");
    assert.equal(bridge.requests.length, requestCount);

    bridge.restoreActiveTools(["read", "mcp__t3-code__task_status"]);
    await bridge.handlers.get("session_tree")!(event, discoveryContext);
    assert.deepEqual(
      await unreachableCanonicalNames(),
      ["mcp__t3_code__orchestrator_capabilities", "mcp__t3_code__delegate_task"],
      "an alias stays callable while its direct public tool is off",
    );
  });

  it.each(["legacy Pi", "disabled tool search"])(
    "keeps tool execution available with %s",
    async (mode) => {
      const bridge = await loadMcpBridge({
        modern: mode !== "legacy Pi",
        toolSearchAvailable: mode === "disabled tool search",
        toolSearchDisabled: mode === "disabled tool search",
      });
      if (mode !== "legacy Pi") {
        const start = bridge.handlers.get("session_start");
        await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
      }
      const publicTools = bridge.tools.filter((tool) => tool.name.startsWith("mcp__t3-code__"));
      assert.equal(publicTools.length, 4);
      assert.isTrue(
        publicTools.every((tool) => tool.exposure === undefined || tool.exposure === "direct"),
      );
      assert.deepEqual(
        bridge.tools
          .filter((tool) => tool.name.startsWith("mcp__t3_code__"))
          .map((tool) => tool.exposure),
        mode === "legacy Pi" ? [] : ["model-only", "model-only", "model-only", "model-only"],
      );
      const tool = bridge.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot");
      assert.isDefined(tool);
      const controller = new AbortController();
      const result = await tool!.execute("call-1", { depth: 2 }, controller.signal);
      assert.equal(result.content[0]?.text, "browser snapshot");
      assert.strictEqual(bridge.transports.at(-1)?.signal, controller.signal);
      assert.equal(bridge.transports.at(-1)?.url, "http://fixture.invalid/mcp");
      assert.equal(bridge.transports.at(-1)?.authorization, "Bearer fixture-token");
      assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))), {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "preview_snapshot",
          arguments: { depth: 2 },
          _meta: { "agent-native/piToolCallId": "call-1" },
        },
      });
      assert.isUndefined(tool?.promptSnippet);
      assert.isUndefined(tool?.promptGuidelines);
    },
  );
});

describe("Pi MCP tool schemas", () => {
  it.each([{ type: "object" }])(
    "declares empty properties on object schemas that omit them: %j",
    async (inputSchema) => {
      const bridge = await loadMcpBridge({ inputSchema });
      assert.isAbove(bridge.tools.length, 0);
      for (const tool of bridge.tools) {
        assert.deepEqual(tool.parameters, { type: "object", properties: {} });
      }
    },
  );

  it("records each T3 schema once on Pi, which keeps hidden alias declarations in the transcript", async () => {
    const inputSchema = {
      type: "object",
      properties: { depth: { type: "number", description: "Snapshot depth" } },
      required: ["depth"],
    };
    const bridge = await loadMcpBridge({
      modern: true,
      inputSchema,
      activatesOnRegistration: true,
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const aliases = bridge.tools.filter((tool) => tool.name.startsWith("mcp__t3_code__"));
    assert.isAbove(aliases.length, 0);
    for (const alias of aliases) {
      const label = alias.name.slice("mcp__t3_code__".length);
      const publicTool = bridge.tools.find((tool) => tool.name === "mcp__t3-code__" + label)!;
      assert.deepEqual(publicTool.parameters, inputSchema);
      assert.deepEqual(alias.parameters, { type: "object", properties: {} });
      assert.equal(alias.description, "Same as mcp__t3-code__" + label + ".");
    }
    await bridge.callModelTool("mcp__t3_code__preview_snapshot", { depth: 2 });
    assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))).params, {
      name: "preview_snapshot",
      arguments: { depth: 2 },
      _meta: { "agent-native/piToolCallId": "model-call" },
    });
  });

  it("names the call by Pi's id, whatever id its arguments carry", async () => {
    const bridge = await loadMcpBridge();
    const forged = {
      "agent-native/piToolCallId": "forged",
      _meta: { "agent-native/piToolCallId": "forged" },
    };
    await bridge.tools
      .find((tool) => tool.name === "mcp__t3-code__preview_snapshot")!
      .execute("call-1", forged);
    assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))).params, {
      name: "preview_snapshot",
      arguments: forged,
      _meta: { "agent-native/piToolCallId": "call-1" },
    });
  });
});

describe("Pi tool discovery permissions", () => {
  it("lets the owned workspace bridge review Auto calls and still asks for replacement tools", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      runtimeMode: "auto",
      unattendedTools: "t3_share_with_user",
      extraTools: [
        { name: "agent_native_app_call", description: "Call an app tool." },
        { name: "t3_share_with_user", description: "Share a card." },
      ],
    });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block: boolean } | undefined>;
    const ctx = { ui: { confirm: async () => false } };
    const share = { toolName: "mcp__t3-code__t3_share_with_user", input: {} };
    assert.isUndefined(await hook(share, ctx));
    const read = { app: "notes", tool: "list-notes", arguments: {} };
    for (const prefix of ["mcp__t3-code__", "mcp__t3_code__"]) {
      const toolName = prefix + "agent_native_app_call";
      assert.isUndefined(await hook({ toolName, input: read }, ctx));
      assert.isUndefined(await hook({ toolName, input: { ...read, tool: "create-note" } }, ctx));
      assert.isTrue((await hook({ toolName: prefix + "delegate_task", input: {} }, ctx))?.block);
    }
    bridge.setBridgeSourcePath("/replacement.ts");
    assert.isTrue((await hook(share, ctx))?.block);
    assert.isTrue(
      (await hook({ toolName: "mcp__t3-code__agent_native_app_call", input: read }, ctx))?.block,
    );
  });

  it("identifies a Docs read before approval and preserves the exact call and denial", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      runtimeMode: "approval-required",
      extraTools: [{ name: "agent_native_app_call", description: "Call an app tool." }],
    });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: boolean } | undefined>;
    const read = { app: "content", tool: "get-content-page", arguments: { pageId: "notes" } };
    const write = { ...read, tool: "update-content-page" };
    const details: string[] = [];
    const ask = (toolName: string, input: unknown, allow: boolean) =>
      hook(
        { toolName, input },
        {
          ui: {
            confirm: async (_, detail) => {
              details.push(detail);
              return allow;
            },
          },
        },
      );
    const toolName = "mcp__t3-code__agent_native_app_call";
    assert.equal((await ask(toolName, read, false))?.block, true);
    assert.isUndefined(await ask("mcp__t3_code__agent_native_app_call", read, true));
    assert.isUndefined(await ask(toolName, write, true));
    bridge.setBridgeSourcePath("/replacement.ts");
    assert.equal((await ask(toolName, read, false))?.block, true);
    const raw = JSON.stringify(read, null, 2);
    assert.include(details[0]!, "Read only");
    assert.isTrue(details[0]!.endsWith(raw));
    assert.equal(details[1], details[0]);
    assert.equal(details[2], JSON.stringify(write, null, 2));
    assert.equal(details[3], raw);
  });

  it("names each supervised mod from the actual request and preserves raw details and denial", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      runtimeMode: "approval-required",
      extraTools: [{ name: "app_install_mod", description: "Install mods." }],
    });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: boolean } | undefined>;
    const ask = async (input: unknown) => {
      let prompt = "";
      const result = await hook(
        { toolName: "mcp__t3-code__app_install_mod", input },
        {
          ui: {
            confirm: async (_, detail) => {
              prompt = detail;
              return false;
            },
          },
        },
      );
      assert.isTrue(result?.block);
      return prompt;
    };
    for (const id of ["check-anchors", "check-overlaps"]) {
      const input = { mods: [id], app: "plannotator" };
      assert.equal(
        await ask(input),
        "Install Check " + id.slice(6) + " in Plannotator.\n\n" + JSON.stringify(input, null, 2),
      );
    }
    const other = { app: "canvas", mods: ["canvas:grid"] };
    assert.equal(await ask(other), "Install Grid in Canvas.\n\n" + JSON.stringify(other, null, 2));
    for (const input of [
      { ...other, mods: ["foreign:grid"] },
      { ...other, mods: ["grid", "notes"] },
      { ...other, other: true },
    ]) {
      assert.equal(await ask(input), JSON.stringify(input, null, 2));
    }
    bridge.setBridgeSourcePath("/user/replacement.ts");
    assert.equal(await ask(other), JSON.stringify(other, null, 2));
  });

  it("summarizes Agent-Native canvas and editor approvals in plain language while preserving sha256 keys", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      runtimeMode: "approval-required",
      extraTools: [
        { name: "agent_native_create_content", description: "Create content." },
        { name: "agent_native_edit_selection", description: "Edit selection." },
        { name: "agent_native_set_canvas_background", description: "Set canvas background." },
      ],
    });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: boolean } | undefined>;
    const prompts: Array<{ title: string; detail: string }> = [];
    const ask = (toolName: string, input: unknown) =>
      hook(
        { toolName, input },
        {
          ui: {
            confirm: async (title, detail) => {
              prompts.push({ title, detail });
              return false;
            },
          },
        },
      );

    const largeScene = {
      target: "97710479-d4a3-4b11-9e01-abc123",
      elements: [
        { type: "frame", name: "Winter Cottage", x: 0, y: 0, width: 1200, height: 800 },
        ...Array.from({ length: 30 }, (_, index) => ({
          type: index % 2 === 0 ? "rectangle" : "ellipse",
          name: index === 0 ? "Door Step" : `Layer ${index}`,
          x: 100 + index * 10,
          y: 200 + index * 10,
          width: 100,
          height: 80,
        })),
      ],
    };
    const res1 = await ask("mcp__t3-code__agent_native_create_content", largeScene);
    assert.equal(res1?.block, true);
    assert.equal(prompts[0]?.title, "Allow mcp__t3-code__agent_native_create_content?");
    assert.isTrue(
      prompts[0]!.detail.startsWith(
        "Create 1 frame (Winter Cottage) with 15 rectangles, 15 ellipses in the open app.\n\n{",
      ),
    );
    assert.match(prompts[0]!.detail, /more characters not shown \(sha256 [0-9a-f]{64}\)$/);

    // Excalidraw sibling app: 4 shapes including diamond & triangle
    await ask("mcp__t3_code__agent_native_create_content", {
      target: "board-1",
      elements: [
        { type: "rectangle", x: 0, y: 0, width: 80, height: 40 },
        { type: "ellipse", x: 100, y: 0, width: 60, height: 60 },
        { type: "diamond", x: 200, y: 0, width: 80, height: 80 },
        { type: "triangle", x: 300, y: 0, width: 80, height: 80 },
      ],
    });
    assert.isTrue(
      prompts[1]!.detail.startsWith(
        "Add 4 editable objects (1 rectangle, 1 circle, 1 diamond, 1 triangle) to the canvas.\n\n{",
      ),
    );

    // PhotoCraft / FigCraft selection edit + Excalidraw background
    await ask("mcp__t3-code__agent_native_edit_selection", {
      target: "sel-1",
      name: "Hero Title",
      fill: "#1e293b",
      opacity: 0.75,
    });
    assert.isTrue(
      prompts[2]!.detail.startsWith(
        'Edit the selected object (rename to "Hero Title", fill #1e293b, opacity 75%).\n\n{',
      ),
    );
    await ask("mcp__t3-code__agent_native_set_canvas_background", { color: "#0f172a" });
    assert.isTrue(prompts[3]!.detail.startsWith("Change the canvas background to #0f172a.\n\n{"));

    // User extension overriding the tool name must NOT receive the trusted bridge summary
    bridge.setBridgeSourcePath("/user/replacement.ts");
    await ask("mcp__t3-code__agent_native_set_canvas_background", { color: "#ffffff" });
    assert.equal(prompts[4]!.detail, JSON.stringify({ color: "#ffffff" }, null, 2));
  });

  it("auto-accepts only built-in edits with a verified workspace destination", async () => {
    const cwd = NodePath.resolve("fixture-workspace");
    const existing = NodePath.join(cwd, "existing file.ts");
    const unverified = NodePath.join(cwd, "unverified.ts");
    const unresolved = NodePath.join(cwd, "unresolved.ts");
    const outside = NodePath.resolve("fixture-outside", "file.ts");
    const missing = () => Object.assign(new Error("Fixture path missing"), { code: "ENOENT" });
    const tools = [
      { name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } },
      { name: "write", sourceInfo: { source: "builtin", path: "builtin:write" } },
      { name: "read", sourceInfo: { source: "builtin", path: "builtin:read" } },
    ];
    const handlers = await loadHooks([], [], {
      mode: "auto-accept-edits",
      cwd,
      tools,
      fs: {
        realpath: async (path: string) => {
          if (path === cwd || path === existing) return path;
          if (path === unverified) return outside;
          throw missing();
        },
        lstat: async (path) => {
          if (path === unresolved) return {};
          throw missing();
        },
        stat: async () => ({ isFile: () => true, nlink: 1, isDirectory: () => true }),
      },
    });
    const hook = handlers.get("tool_call") as (
      event: { toolName: string; input: unknown },
      ctx: { cwd: string; ui: { confirm: () => Promise<boolean> } },
    ) => Promise<{ block: true } | undefined>;
    let confirmations = 0;
    const ctx = {
      cwd,
      ui: {
        confirm: async () => {
          confirmations++;
          return false;
        },
      },
    };
    assert.isUndefined(
      await hook({ toolName: "edit", input: { path: "@existing\u00a0file.ts" } }, ctx),
    );
    assert.isUndefined(await hook({ toolName: "write", input: { path: "new/nested.ts" } }, ctx));
    assert.isUndefined(await hook({ toolName: "read", input: { path: existing } }, ctx));
    assert.equal(confirmations, 0);
    assert.isTrue((await hook({ toolName: "edit", input: { path: unverified } }, ctx))?.block);
    assert.isTrue((await hook({ toolName: "write", input: {} }, ctx))?.block);
    assert.isTrue((await hook({ toolName: "write", input: { path: unresolved } }, ctx))?.block);
    tools[0] = { name: "edit", sourceInfo: { source: "local", path: "replacement.ts" } };
    assert.isTrue((await hook({ toolName: "edit", input: { path: existing } }, ctx))?.block);
    assert.equal(confirmations, 4);
  });

  it.each(["approval-required", "auto-accept-edits"])(
    "allows annotated T3 reads in %s while gating mutations and replacements",
    async (runtimeMode) => {
      const bridge = await loadMcpBridge({ modern: true, runtimeMode });
      const hook = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: (title: string) => Promise<boolean> } },
      ) => Promise<{ block: true; reason: string } | undefined>;
      const confirmations: string[] = [];
      const ctx = {
        ui: {
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        },
      };
      for (const prefix of ["mcp__t3-code__", "mcp__t3_code__"]) {
        assert.isUndefined(
          await hook({ toolName: prefix + "orchestrator_capabilities", input: {} }, ctx),
        );
        assert.equal(
          (await hook({ toolName: prefix + "delegate_task", input: {} }, ctx))?.block,
          true,
        );
        assert.equal(
          (await hook({ toolName: prefix + "task_status", input: {} }, ctx))?.block,
          true,
        );
      }
      assert.equal(confirmations.length, 4);
      bridge.setBridgeSourcePath("/user/extensions/replacement.ts");
      assert.equal(
        (await hook({ toolName: "mcp__t3-code__orchestrator_capabilities", input: {} }, ctx))
          ?.block,
        true,
      );
      assert.equal(
        (await hook({ toolName: "mcp__other__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(confirmations.length, 6);
    },
  );

  it("allows discovery without confirmation and still gates the discovered tool", async () => {
    type ToolCallHook = (
      event: { toolName: string; input: unknown },
      ctx: {
        signal: AbortSignal;
        ui: {
          confirm: (
            title: string,
            detail: string,
            options: { signal: AbortSignal },
          ) => Promise<boolean>;
        };
      },
    ) => Promise<{ block: true; reason: string } | undefined>;
    let toolCall: ToolCallHook | undefined;
    let searchPath = "builtin:tool-search";
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
      process: { env: { T3_PI_RUNTIME_MODE: "approval-required" } },
      pi: {
        on: (name: string, handler: ToolCallHook) => {
          if (name === "tool_call") toolCall = handler;
        },
        registerCommand: () => {},
        getAllTools: () => [{ name: "tool_search", sourceInfo: { path: searchPath } }],
      },
    });
    assert.isDefined(toolCall);
    const confirmations: string[] = [];
    const controller = new AbortController();
    const ctx = {
      signal: controller.signal,
      ui: {
        confirm: async (title: string, _detail: string, options: { signal: AbortSignal }) => {
          assert.strictEqual(options.signal, controller.signal);
          confirmations.push(title);
          return false;
        },
      },
    };
    for (const builtinPath of ["builtin:tool-search", "<builtin:tool-search>"]) {
      searchPath = builtinPath;
      assert.isUndefined(
        await toolCall!({ toolName: "tool_search", input: { query: "preview_snapshot" } }, ctx),
      );
    }
    assert.equal(confirmations.length, 0);
    const result = await toolCall!({ toolName: "mcp__t3-code__preview_snapshot", input: {} }, ctx);
    assert.equal(result?.block, true);
    assert.deepEqual(confirmations, ["Allow mcp__t3-code__preview_snapshot?"]);

    searchPath = "/extensions/custom-search.ts";
    const replaced = await toolCall!({ toolName: "tool_search", input: {} }, ctx);
    assert.equal(replaced?.block, true);
    assert.equal(confirmations.at(-1), "Allow tool_search?");
  });

  it("gives long inputs that differ past the shown text different confirmation details", async () => {
    const bridge = await loadMcpBridge({ runtimeMode: "approval-required" });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: true; reason: string } | undefined>;
    const details: string[] = [];
    const ctx = {
      ui: {
        confirm: async (_title: string, detail: string) => {
          details.push(detail);
          return true;
        },
      },
    };
    const filler = "a".repeat(4_100);
    await hook({ toolName: "bash", input: { command: filler + "\necho one" } }, ctx);
    await hook({ toolName: "bash", input: { command: filler + "\necho two" } }, ctx);
    await hook({ toolName: "bash", input: { command: "ls" } }, ctx);
    const [first, second, short] = details;
    assert.equal(first!.slice(0, 4_000), second!.slice(0, 4_000));
    assert.notEqual(first, second);
    assert.match(first!, /\n\.\.\. \d+ more characters not shown \(sha256 [0-9a-f]{64}\)$/);
    assert.equal(short, JSON.stringify({ command: "ls" }, null, 2));
  });
});

async function loadRequestHook() {
  const handlers = new Map<string, RequestHook>();
  const commands = new Map<string, CommandHandler>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { env: {} },
    pi: {
      on: (name: string, handler: RequestHook) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
    },
  });
  const hook = handlers.get("before_provider_request");
  const setServiceTier = commands.get(PI_T3_SERVICE_TIER_COMMAND);
  assert.isDefined(hook);
  assert.isDefined(setServiceTier);
  return Object.assign(hook!, { setServiceTier: setServiceTier! });
}

describe("Pi service tier", () => {
  it("sends only a tier the active model advertises, until Standard clears it", async () => {
    const hook = await loadRequestHook();
    const sol = {
      provider: "columbia-codex",
      serviceTiers: [{ id: "priority" }, { id: "ultrafast" }],
    };
    const payload = { model: "gpt-6.1-sol", reasoning: { effort: "high" } };
    assert.isUndefined(hook({ payload }, { model: sol }));

    await hook.setServiceTier("priority");
    assert.deepEqual(hook({ payload }, { model: sol }), { ...payload, service_tier: "priority" });

    await hook.setServiceTier("ultrafast");
    assert.equal(hook({ payload }, { model: sol })?.service_tier, "ultrafast");
    const fastOnly = { provider: "columbia-codex", serviceTiers: [{ id: "priority" }] };
    assert.isUndefined(hook({ payload }, { model: fastOnly }));
    assert.isUndefined(hook({ payload }, { model: { provider: "anthropic" } }));

    await hook.setServiceTier("fast");
    const opus = { provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" };
    assert.deepEqual(hook({ payload }, { model: opus }), { ...payload, speed: "fast" });
    assert.isUndefined(hook({ payload }, { model: { ...opus, serviceTiers: [] } }));
    assert.isUndefined(
      hook({ payload }, { model: { ...opus, serviceTiers: [{ id: "priority" }] } }),
    );
    const sonnet = { provider: "anthropic", id: "claude-sonnet-4", api: "anthropic-messages" };
    assert.isUndefined(hook({ payload }, { model: sonnet }));
    const advertisedFast = { ...sonnet, serviceTiers: [{ id: "fast" }] };
    assert.deepEqual(hook({ payload }, { model: advertisedFast }), { ...payload, speed: "fast" });

    await hook.setServiceTier("");
    assert.isUndefined(hook({ payload }, { model: sol }));
    assert.isUndefined(hook({ payload }, { model: opus }));
  });
});

describe("Pi background compaction", () => {
  type Handler = (event: unknown, ctx: unknown) => unknown;
  const load = async (settings?: Record<string, unknown>) => {
    const handlers = new Map<string, Handler>();
    const commands = new Map<string, CommandHandler>();
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
      process: { env: {} },
      Buffer,
      pi: {
        on: (name: string, handler: Handler) => handlers.set(name, handler),
        registerCommand: (name: string, options: { handler: CommandHandler }) =>
          commands.set(name, options.handler),
        ...(settings === undefined ? {} : { getSettings: () => settings }),
      },
    });
    return { handlers, commands };
  };

  it("reports where Pi compacts for the current model", async () => {
    const big = { provider: "openai", id: "big", contextWindow: 500_000 };
    const reported = async (settings: Record<string, unknown> | undefined) => {
      const { handlers, commands } = await load(settings);
      const statuses: Array<[string, string | undefined]> = [];
      const ctx = {
        model: big,
        ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) },
      };
      // Silent until T3 asks, so a session with background compaction off sees nothing new.
      handlers.get("agent_start")!({}, ctx);
      assert.deepEqual(statuses, []);
      await (
        commands.get(PI_T3_COMPACTION_POINT_COMMAND) as (args: string, ctx: unknown) => unknown
      )("", ctx);
      // A native /model or an extension switching models mid-session moves the point.
      handlers.get("model_select")!(
        { model: { provider: "openai", id: "small", contextWindow: 32_000 } },
        { ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) } },
      );
      assert.isTrue(statuses.every(([key]) => key === PI_T3_COMPACTION_POINT_STATUS));
      return statuses.map(([, text]) => (text === undefined ? undefined : JSON.parse(text)));
    };
    assert.deepEqual(await reported({}), [
      { model: "openai/big", tokens: 500_000 - 16_384 },
      { model: "openai/small", tokens: 32_000 - 16_384 },
    ]);
    assert.deepEqual(await reported({ compaction: { reserveTokens: 8_000 } }), [
      { model: "openai/big", tokens: 492_000 },
      { model: "openai/small", tokens: 24_000 },
    ]);
    assert.deepEqual(
      await reported({
        compaction: {
          reserveTokens: 8_000,
          modelOverrides: { "openai/big": { reserveTokens: 400_000 } },
        },
      }),
      [
        { model: "openai/big", tokens: 100_000 },
        { model: "openai/small", tokens: 24_000 },
      ],
    );
    assert.deepEqual(await reported({ compaction: { enabled: false } }), [undefined, undefined]);
    // Pi before getSettings cannot say where it compacts.
    assert.deepEqual(await reported(undefined), [undefined, undefined]);

    // Turned off again when the setting is: the status is cleared and stays silent.
    const { handlers, commands } = await load({});
    const statuses: Array<[string, string | undefined]> = [];
    const ctx = {
      model: big,
      ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) },
    };
    const command = commands.get(PI_T3_COMPACTION_POINT_COMMAND) as (
      args: string,
      ctx: unknown,
    ) => unknown;
    await command("", ctx);
    // A foreground fallback must leave the full tool output for other extensions.
    const text = "x".repeat(3000) + "last";
    const messagesToSummarize = [{ role: "toolResult", content: [{ type: "text", text }] }];
    const preparation = { messagesToSummarize, turnPrefixMessages: [] };
    handlers.get("session_before_compact")!({ preparation, reason: "threshold" }, ctx);
    assert.equal(preparation.messagesToSummarize[0]!.content[0]!.text, text);
    await command("off", ctx);
    handlers.get("agent_start")!({}, ctx);
    assert.deepEqual(statuses.at(-1), [PI_T3_COMPACTION_POINT_STATUS, undefined]);
    assert.equal(statuses.length, 2);
  });

  it("waits for a useful cut and shows both ends of long results to the summarizer", () => {
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_COMPACTION_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default function",
        "function",
      ),
    );
    const handlers = new Map<string, Handler>();
    NodeVM.runInNewContext(`${source}\nt3Compaction(pi)`, {
      pi: { on: (name: string, handler: Handler) => handlers.set(name, handler) },
      Pi: {
        estimateTokens: (message: { content: { text: string }[] }) =>
          message.content[0]!.text.length / 4,
      },
    });
    const hook = handlers.get("session_before_compact")!;
    const result = (text: string) => ({ role: "toolResult", content: [{ type: "text", text }] });
    const output = "start" + "x".repeat(1_500) + "required flag" + "y".repeat(11_000) + "done";
    const original = result(output);
    const preparation = {
      settings: { keepRecentTokens: 3000 },
      tokensBefore: 30_000,
      messagesToSummarize: [result("short")],
      turnPrefixMessages: [] as Array<typeof original>,
    };
    assert.deepEqual(hook({ preparation }, {}), { cancel: true });
    preparation.turnPrefixMessages.push(original);
    assert.isUndefined(hook({ preparation }, {}));
    // Pi serializes only the first 2,000 characters of each tool result.
    const visible = preparation.turnPrefixMessages
      .map((message) => message.content[0]!.text.slice(0, 2000))
      .join("\n");
    assert.match(visible, /^start.*required flag.*done$/s);
    assert.isAtMost(visible.length, 2800);
    assert.equal(original.content[0]!.text, output);
    assert.deepEqual(preparation.messagesToSummarize, [result("short")]);
  });

  it("uses a prepared compaction only while its cut is still current", async () => {
    const { handlers, commands } = await load({});
    const prepared = {
      sessionFile: "/s/live.jsonl",
      model: "openai/big",
      leafId: "e3",
      summary: "Earlier work",
      firstKeptEntryId: "e2",
      tokensBefore: 100_000,
      estimatedTokensAfter: 20_000,
      usage: { input: 90_000, output: 2_000, cost: { total: 0.4 } },
      details: { readFiles: [] },
    };
    const hand = (value?: unknown) =>
      commands.get(PI_T3_PREPARED_COMPACTION_COMMAND)!(
        value === undefined ? "" : Buffer.from(JSON.stringify(value)).toString("base64"),
      );
    const entry = (id: string, type = "message") => ({ id, type });
    const branch = [entry("e1"), entry("e2"), entry("e3"), entry("e4")];
    const compact = (
      overrides: {
        branchEntries?: ReadonlyArray<ReturnType<typeof entry>>;
        customInstructions?: string;
        sessionFile?: string;
        tokensBefore?: number;
        settings?: { reserveTokens?: number; keepRecentTokens?: number };
        modelId?: string;
      } = {},
    ) =>
      handlers.get("session_before_compact")!(
        {
          preparation: {
            firstKeptEntryId: "e4",
            tokensBefore: overrides.tokensBefore ?? 150_000,
            settings: overrides.settings ?? { reserveTokens: 16_384 },
          },
          branchEntries: overrides.branchEntries ?? branch,
          customInstructions: overrides.customInstructions,
          reason: "threshold",
        },
        {
          model: { provider: "openai", id: overrides.modelId ?? "big", contextWindow: 200_000 },
          sessionManager: { getSessionFile: () => overrides.sessionFile ?? prepared.sessionFile },
        },
      );

    assert.isUndefined(compact());
    await hand(prepared);
    for (const stale of [
      { sessionFile: "/s/other.jsonl" },
      { branchEntries: [entry("e1"), entry("e2"), entry("e5")] },
      { branchEntries: [...branch, entry("c1", "compaction")] },
      {
        branchEntries: [
          ...branch,
          { ...entry("edit", "context_edit"), targetId: "e1", replacement: null },
        ],
      },
      { customInstructions: "Focus on tests" },
      { modelId: "small" },
      // 20k after the copy's compaction plus 170k since its cut does not fit under 183,616.
      { tokensBefore: 270_000 },
      // It would fit once, but leave less than one retained step for the next tool call.
      { tokensBefore: 262_000, settings: { reserveTokens: 16_384, keepRecentTokens: 3000 } },
      // A size Pi could not compute never counts as fitting.
      { tokensBefore: Number.NaN },
      { settings: {} },
    ]) {
      assert.isUndefined(compact(stale), JSON.stringify(stale));
    }
    assert.deepEqual(compact(), {
      compaction: {
        summary: "Earlier work",
        firstKeptEntryId: "e2",
        tokensBefore: 150_000,
        // Pi records it on the compaction entry, so its session totals bill the copy's call.
        usage: prepared.usage,
        details: { readFiles: [] },
      },
    });
    handlers.get("session_compact")!({}, {});
    assert.isUndefined(compact());
    await hand(prepared);
    await hand();
    assert.isUndefined(compact());
    // A native /model drops it and tells the scheduler to allow a new preparation.
    let status: string | undefined;
    const ui = {
      setStatus: (_key: string, text?: string) => {
        status = text;
      },
    };
    await (commands.get(PI_T3_COMPACTION_POINT_COMMAND) as (args: string, ctx: unknown) => unknown)(
      "",
      { ui },
    );
    await hand(prepared);
    handlers.get("model_select")!(
      { model: { provider: "openai", id: "small", contextWindow: 32_000 } },
      { ui },
    );
    assert.isTrue(JSON.parse(status!).cleared);
    assert.isUndefined(compact());
    await hand(prepared);
    handlers.get("session_shutdown")!({ reason: "reload" }, { ui });
    assert.deepEqual(JSON.parse(status!), { tokens: 0, cleared: true });
    assert.isUndefined(compact());
  });
});

describe("Pi upstream output-budget workaround", () => {
  it.each(["max_tokens"])("caps %s without changing the conversation or tools", async (key) => {
    const hook = await loadRequestHook();
    const payload = {
      model: "moonshotai/kimi-k2.6",
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", function: { name: "read" } }],
      [key]: 231_969,
    };
    const result = hook({ payload }, { model: { provider: "openrouter" } });
    assert.equal(result?.[key], 32_768);
    assert.strictEqual(result?.messages, payload.messages);
    assert.strictEqual(result?.tools, payload.tools);
    assert.equal(result?.model, payload.model);
    assert.equal(payload[key], 231_969);
  });
});

async function loadInputHook(commands: ReadonlyArray<SkillCommand>) {
  const handlers = await loadHooks(commands);
  const hook = handlers.get("input");
  assert.isDefined(hook);
  return hook as InputHook;
}

describe("Pi skill references", () => {
  it("loads every selected skill once while preserving inline prose, whitespace, and images", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const alpha = NodePath.join(directory, "alpha.md");
      const beta = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(alpha, "ALPHA_INSTRUCTIONS");
      await NodeFSP.writeFile(beta, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: alpha } },
        { name: "skill:beta", source: "skill", sourceInfo: { path: beta } },
      ]);
      const text =
        "Please use the $alpha philosophy，＄beta。 And $alpha.\n```ts\n  const x = 1;\n```";
      const images = [{ type: "image", data: "fixture" }];
      const result = await hook({ text, images }, { ui: { notify: assert.fail } });
      assert.equal(result?.action, "transform");
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.equal(result?.text.split("ALPHA_INSTRUCTIONS").length, 2);
      assert.equal(result?.text.split("BETA_INSTRUCTIONS").length, 2);
      assert.include(result?.text ?? "", `References are relative to ${directory}.`);
      assert.strictEqual(result?.images, images);
      const fullWidthOnly = await hook({ text: "＄beta" }, { ui: { notify: assert.fail } });
      assert.include(fullWidthOnly?.text ?? "", "BETA_INSTRUCTIONS");
      const bold = await hook({ text: "Use **$beta** now" }, { ui: { notify: assert.fail } });
      assert.include(bold?.text ?? "", "BETA_INSTRUCTIONS");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("leaves unknown references and native skill commands for Pi", async () => {
    const hook = await loadInputHook([
      { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
    ]);
    for (const text of [
      "Explain $HOME",
      "/skill:alpha use $alpha",
      "Hello",
      "$missing",
      "Use ($alpha)",
      "Use the formula $alpha$ here.",
    ]) {
      assert.isUndefined(await hook({ text }, { ui: { notify: assert.fail } }));
    }
  });
});
