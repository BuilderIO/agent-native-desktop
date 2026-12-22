import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  COMPOSER_CONTEXT_KINDS,
  ComposerContextRecord,
  OrchestrationMessageContext,
  isStoreInstallCall,
  storeInstallSelection,
} from "./composerContext.ts";

const decodeRecord = Schema.decodeUnknownOption(ComposerContextRecord);
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const base = { version: 1, contextId: "ctx_1" } as const;

const knownRecords: Record<(typeof COMPOSER_CONTEXT_KINDS)[number], Record<string, unknown>> = {
  image: {
    ...base,
    kind: "image",
    label: "checkout-error.png",
    attachmentId: "att_1",
    name: "checkout-error.png",
    mimeType: "image/png",
    sizeBytes: 1234,
  },
  file: {
    ...base,
    kind: "file",
    label: "notes.txt",
    attachmentId: "att_2",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
  },
  terminal: {
    ...base,
    kind: "terminal",
    label: "Terminal 1 lines 509-514",
    terminalId: "term-1",
    terminalLabel: "Terminal 1",
    lineStart: 509,
    lineEnd: 514,
    text: "error: boom\n  at main.ts:1",
  },
  element: {
    ...base,
    kind: "element",
    label: "<Button>",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    tagName: "button",
    selector: "#pay",
    htmlPreview: '<button id="pay">Pay</button>',
    componentName: "Button",
    source: { functionName: "Button", fileName: "Button.tsx", lineNumber: 12, columnNumber: 3 },
    styles: "color: red;",
  },
  "preview-annotation": {
    ...base,
    kind: "preview-annotation",
    label: "Checkout",
    annotationId: "ann_1",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Make this bigger",
    targetSummary: "1 selected element",
    styleChanges: ["font-size: 20px"],
    elements: [
      {
        pageUrl: "http://localhost:3000/checkout",
        pageTitle: "Checkout",
        tagName: "button",
        selector: "#pay",
        htmlPreview: "<button>Pay</button>",
        componentName: "Button",
        source: null,
        styles: "",
      },
    ],
    screenshotContextId: "ctx_2",
  },
  "review-comment": {
    ...base,
    kind: "review-comment",
    label: "ChatComposer.tsx L4118",
    sectionId: "diff-1",
    sectionTitle: "Changes",
    filePath: "apps/web/src/ChatComposer.tsx",
    startIndex: 4118,
    endIndex: 4118,
    rangeLabel: "L4118",
    text: "Why is this here?",
    diff: "+ const x = 1;",
    fenceLanguage: "diff",
    pullRequest: {
      number: 42,
      title: "Improve context chips",
      url: "https://github.com/pingdotgg/t3code/pull/42",
      headBranch: "feat/context-chips",
      baseBranch: "main",
      state: "open",
      isDraft: false,
    },
  },
  mention: { ...base, kind: "mention", label: "@src/index.ts", path: "src/index.ts" },
  skill: { ...base, kind: "skill", label: "$pinchtab", name: "pinchtab" },
  thread: {
    ...base,
    kind: "thread",
    label: "Fix login flow",
    environmentId: "environment-1",
    threadId: "thread-1",
    title: "Fix login flow",
  },
  environment: {
    ...base,
    kind: "environment",
    label: "vps",
    environmentId: "environment-vps",
  },
  response: {
    ...base,
    kind: "response",
    label: "Reviewer (search) finished",
    citation: {
      version: 1,
      environmentId: "environment-1",
      threadId: "thread-1",
      messageId: "message-1",
      text: "Reviewer (search) finished and returned blocked on one finding.",
      start: 0,
      end: 63,
      prefix: "",
      suffix: " I read its report",
    },
    itemId: "turn-item-1",
    subagents: [
      { threadId: "thread-2", title: "review pr 412 (search)" },
      { threadId: "thread-3", title: "review pr 413", environmentId: "environment-2" },
    ],
  },
};

describe("ComposerContextRecord", () => {
  it("keeps unknown kinds with their payload", () => {
    const decoded = decodeRecord({
      ...base,
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
    expect(Option.getOrThrow(decoded)).toEqual({
      version: 1,
      contextId: "ctx_1",
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
  });
});

describe("OrchestrationMessageContext", () => {
  it("accepts the boolean app chat flag inferred for a prepared source turn", () => {
    const prepared = { version: 1 as const, records: [], appChat: true };
    const context: OrchestrationMessageContext = prepared;
    expect(decodeContext(context).appChat).toBe(true);
    expect(decodeContext({ ...context, appChat: false }).appChat).toBe(false);
    expect(() => decodeContext({ ...context, appChat: "true" })).toThrow();
  });

  it("drops undecodable records and keeps valid siblings", () => {
    const context = decodeContext({
      version: 1,
      records: [
        knownRecords.skill,
        { version: 1, kind: "image" },
        { ...knownRecords.terminal, contextId: "ctx_2" },
      ],
    });
    expect(context.records.map((record) => record.kind)).toEqual(["skill", "terminal"]);
  });
});

describe("ReviewCommentContextRecord", () => {
  it("accepts a section id derived from a maximum-length file path", () => {
    const filePath = `src/${"a".repeat(2_044)}`;
    const decoded = decodeRecord({
      ...knownRecords["review-comment"],
      sectionId: `pull-request-guide:${filePath}`,
      filePath,
    });
    expect(Option.getOrThrow(decoded)).toMatchObject({ kind: "review-comment", filePath });
  });
});

describe("storeInstallSelection", () => {
  const context = (payload: Record<string, unknown>) =>
    decodeContext({
      version: 1,
      records: [{ ...base, kind: "app-view", label: "Canvas", payload }],
    });
  const get = { mod: true, installAppId: "canvas", installTool: "agent_native_app_get" };

  it("allows only the call the person chose", () => {
    const selection = storeInstallSelection(context(get));
    const canvas = { app: "canvas", action: "get" };
    expect(isStoreInstallCall(selection, "agent_native_app_get", canvas)).toBe(true);
    expect(
      isStoreInstallCall(selection, "agent_native_app_get", { action: "get", app: "canvas" }),
    ).toBe(true);
    for (const [tool, input] of [
      ["agent_native_app_get", { app: "notes", action: "get" }],
      ["agent_native_app_get", { app: "canvas", action: "open" }],
      ["agent_native_app_get", { ...canvas, extra: true }],
      ["agent_native_app_get", { app: "canvas" }],
      ["agent_native_app_get", undefined],
      ["agent_native_app_call", canvas],
    ] as const) {
      expect(isStoreInstallCall(selection, tool, input)).toBe(false);
    }
    expect(isStoreInstallCall(undefined, "agent_native_app_get", canvas)).toBe(false);
  });

  it("covers the chosen mods and no others", () => {
    const selection = storeInstallSelection(
      context({ ...get, installTool: "app_install_mod", installMods: ["a", "b"] }),
    );
    const call = (mods: string[]) =>
      isStoreInstallCall(selection, "app_install_mod", { app: "canvas", mods });
    expect(call(["a", "b"])).toBe(true);
    expect(call(["a", "b", "c"])).toBe(false);
    expect(call(["a", "c"])).toBe(false);
  });

  it("ignores app data, repairs and imports", () => {
    expect(storeInstallSelection(undefined)).toBeUndefined();
    expect(storeInstallSelection(context({ data: get }))).toBeUndefined();
    expect(storeInstallSelection(context({ mod: true, installAppId: "canvas" }))).toBeUndefined();
    expect(
      storeInstallSelection(context({ ...get, installTool: "app_install_mod" })),
    ).toBeUndefined();
    expect(storeInstallSelection(context({ ...get, installAppId: "../x" }))).toBeUndefined();
  });
});
