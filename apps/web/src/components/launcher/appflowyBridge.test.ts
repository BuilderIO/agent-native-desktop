import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  APPFLOWY_SELECTION_KEY,
  buildAppFlowyPrompt,
  deliverAppFlowyMention,
  parseAppFlowyMention,
} from "./appflowyBridge";

const ENV_ID = "env-test" as EnvironmentId;
const question = {
  deliveryId: "d1",
  threadId: "d1",
  handle: "claude",
  assistantName: "Claude",
  text: "Our launch plan has three open risks.",
  question: "Make this clearer.",
};

describe("AppFlowy assistant mentions", () => {
  it("builds the prompt from fixed framing, the question and the selected text only", () => {
    expect(buildAppFlowyPrompt(question)).toBe(
      [
        "A person selected this text in an AppFlowy document and asked you about it.",
        "Answer in plain text. You cannot see the rest of the document or any other page, and you cannot edit anything.",
        "",
        "Question: Make this clearer.",
        "",
        "```text",
        "Our launch plan has three open risks.",
        "```",
      ].join("\n"),
    );
  });

  it("uses a default question and keeps backticks in the text from closing the fence", () => {
    const prompt = buildAppFlowyPrompt({ ...question, question: "", text: "use ``` to fence" });
    expect(prompt).toContain("Question: Improve this text and point out any problems.");
    expect(prompt).toContain("````text\nuse ``` to fence\n````");
  });

  it("sends the selection exactly as written", () => {
    const text = "# Plan\n\n- [ ] ship ${soon}\n\ttabbed";
    expect(buildAppFlowyPrompt({ ...question, text })).toContain(`\n${text}\n`);
  });

  it("drops every field except the allowed ones", () => {
    const parsed = parseAppFlowyMention({
      ...question,
      pageTitle: "Salary review",
      workspace: "Acme private",
      email: "me@example.com",
      pages: ["other page"],
      token: "hunter2",
    });
    expect(parsed).toEqual(question);
    expect(JSON.stringify(parsed)).not.toMatch(/Salary|Acme|example\.com|other page|hunter2/);
  });

  it("refuses malformed or oversized questions", () => {
    expect(parseAppFlowyMention(null)).toBeNull();
    expect(parseAppFlowyMention({ ...question, text: "" })).toBeNull();
    expect(parseAppFlowyMention({ ...question, text: "   " })).toBeNull();
    expect(parseAppFlowyMention({ ...question, text: "x".repeat(6001) })).toBeNull();
    expect(parseAppFlowyMention({ ...question, text: "note\u0000" })).toBeNull();
    expect(parseAppFlowyMention({ ...question, question: "q".repeat(501) })).toBeNull();
    expect(parseAppFlowyMention({ ...question, deliveryId: 5 })).toBeNull();
  });

  it("delivers to the chosen local assistant and writes the reply back", async () => {
    const replies: unknown[] = [];
    const deliver = vi.fn(async (_id, _key, mention) => {
      mention.response?.send("Lead with the risk.");
      return true;
    });
    const ok = await deliverAppFlowyMention(
      { ...question, pageTitle: "prod" },
      {
        signal: new AbortController().signal,
        environmentId: ENV_ID,
        apis: {
          workspaceAppAssistantMentions: () => ({
            environmentId: ENV_ID,
            assistants: [{ handle: "claude", name: "Claude" }],
            deliver,
          }),
        },
        postReply: async (payload) => void replies.push(payload),
      },
    );
    expect(ok).toBe(true);
    expect(deliver).toHaveBeenCalledWith(
      "appflowy",
      APPFLOWY_SELECTION_KEY,
      expect.objectContaining({
        handle: "claude",
        deliveryId: "d1",
        prompt: buildAppFlowyPrompt(question),
      }),
    );
    expect(JSON.stringify(deliver.mock.calls)).not.toContain("prod");
    expect(replies).toEqual([
      {
        deliveryId: "d1",
        threadId: "d1",
        text: "Lead with the risk.",
        assistantName: "Claude",
      },
    ]);
  });

  it("answers with an error when the assistant is gone or delivery fails", async () => {
    const replies: Array<{ error?: boolean | undefined }> = [];
    const post = async (payload: { error?: boolean | undefined }) => void replies.push(payload);
    const gone = await deliverAppFlowyMention(question, {
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      apis: {
        workspaceAppAssistantMentions: () => ({
          environmentId: ENV_ID,
          assistants: [],
          deliver: async () => true,
        }),
      },
      postReply: post,
    });
    const failed = await deliverAppFlowyMention(question, {
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      apis: {
        workspaceAppAssistantMentions: () => ({
          environmentId: ENV_ID,
          assistants: [{ handle: "claude", name: "Claude" }],
          deliver: async () => false,
        }),
      },
      postReply: post,
    });
    expect([gone, failed]).toEqual([false, false]);
    expect(replies.map((reply) => reply.error)).toEqual([true, true]);
  });

  it("never delivers a question that fails validation", async () => {
    const deliver = vi.fn(async () => true);
    const ok = await deliverAppFlowyMention(
      { ...question, text: "" },
      {
        signal: new AbortController().signal,
        environmentId: ENV_ID,
        apis: {
          workspaceAppAssistantMentions: () => ({
            environmentId: ENV_ID,
            assistants: [{ handle: "claude", name: "Claude" }],
            deliver,
          }),
        },
        postReply: async () => {},
      },
    );
    expect(ok).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
  });
});
