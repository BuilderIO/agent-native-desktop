import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  CODE_SERVER_APP_KEY,
  reviewReplacement,
  buildCodeServerPrompt,
  codeServerAssistantRoster,
  deliverCodeServerMention,
  folderBasename,
  formatCodeServerSelectionPrompt,
  subscribeCodeServerSelection,
} from "./codeServerMention";

describe("codeServerMention", () => {
  it("extracts folder basenames and frames project context cleanly", () => {
    expect(folderBasename("/Users/steve/Projects/my-app/")).toBe("my-app");
    expect(folderBasename(undefined)).toBe("");
    expect(buildCodeServerPrompt("Explain this hook", "/Users/steve/Projects/my-app")).toBe(
      'Working in Code OSS project "my-app":\n\nExplain this hook',
    );
    expect(buildCodeServerPrompt("Explain this hook")).toBe("Explain this hook");
  });

  it("deduplicates editor recipients and delivers mentions through the #2017 editor app key", async () => {
    const deliver = vi.fn(async () => true);
    const apis = {
      workspaceAppAssistantMentions: () => ({
        assistants: [{ handle: "fallback", name: "Fallback" }],
        editorRecipients: [
          {
            handle: "claude",
            name: "Claude",
            editorProvider: "claude-personal-1" as ProviderInstanceId,
          },
          {
            handle: "Claude",
            name: "Claude Duplicate",
            editorProvider: "claude-personal-2" as ProviderInstanceId,
          },
        ],
        deliver,
      }),
    };

    const roster = codeServerAssistantRoster("local" as EnvironmentId, apis);
    expect(roster).toHaveLength(1);
    expect(roster[0]?.handle).toBe("claude");

    const ok = await deliverCodeServerMention(roster[0]!, "Review the diff in auth.ts", {
      projectPath: "/Users/steve/Projects/demo-repo",
      environmentId: "local" as EnvironmentId,
      deliveryId: "delivery-1",
      apis,
    });
    expect(ok).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith(
      "code-server",
      CODE_SERVER_APP_KEY,
      expect.objectContaining({
        handle: "claude",
        deliveryId: "delivery-1",
        editorProvider: "claude-personal-1",
        source: {
          conversationId: "code-server:demo-repo",
          label: "VS Code (OSS) · Claude",
        },
        prompt: 'Working in Code OSS project "demo-repo":\n\nReview the diff in auth.ts',
      }),
    );
  });

  it("rejects empty prompts and missing mention targets without throwing", async () => {
    const apis = { workspaceAppAssistantMentions: () => null };
    expect(
      await deliverCodeServerMention({ handle: "claude", name: "Claude" }, "   ", { apis }),
    ).toBe(false);
    expect(
      await deliverCodeServerMention({ handle: "claude", name: "Claude" }, "Help", { apis }),
    ).toBe(false);
  });

  it("formats host context-menu selections with safe Markdown fences", () => {
    expect(formatCodeServerSelectionPrompt("explain", "const x = 1;")).toBe(
      "Explain this selection:\n\n```\nconst x = 1;\n```",
    );
    expect(formatCodeServerSelectionPrompt("review", "const md = ```code```;")).toBe(
      "Review this selection for bugs or edge cases:\n\n````\nconst md = ```code```;\n````",
    );
    expect(formatCodeServerSelectionPrompt("custom", "   ")).toBe("");
  });

  it("subscribes to the shared local-web selection bridge filtered to code-server", () => {
    let emit: ((event: { id: string; action: string; selection: string }) => void) | undefined;
    const unsubscribe = vi.fn();
    const received: Array<{ action: string; selection: string }> = [];

    const stop = subscribeCodeServerSelection((event) => received.push(event), {
      onLocalWebSelection: (listener) => {
        emit = listener;
        return unsubscribe;
      },
    });

    emit?.({ id: "memos", action: "explain", selection: "ignore memos selection" });
    emit?.({ id: "code-server", action: "explain", selection: "   " });
    emit?.({ id: "code-server", action: "review", selection: "  return ok;  " });

    expect(received).toEqual([{ action: "review", selection: "return ok;" }]);
    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    const noop = subscribeCodeServerSelection(() => {}, {});
    expect(() => noop()).not.toThrow();
  });
});

it("accepts one complete fenced edit and rejects ambiguous or incomplete replies", () => {
  const example = "```ts\n  if (n) return n;\n```";
  expect(reviewReplacement(example)).toBe("  if (n) return n;");
  for (const reply of [
    "No changes",
    "```ts\ntruncated",
    example + "\n" + example,
    "```\n \n```",
    "Explanation\n" + example,
  ])
    expect(reviewReplacement(reply)).toBe("");
});
