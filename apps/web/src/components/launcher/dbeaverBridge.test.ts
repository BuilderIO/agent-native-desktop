import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  DBEAVER_SELECTION_KEY,
  buildDBeaverPrompt,
  deliverDBeaverMention,
  parseDBeaverMention,
} from "./dbeaverBridge";

const ENV_ID = "env-test" as EnvironmentId;
const question = {
  deliveryId: "d1",
  threadId: "d1",
  handle: "claude",
  assistantName: "Claude",
  sql: "select * from orders where total > 100",
  dialect: "sqlite",
  question: "Why is this slow?",
};

describe("DBeaver assistant mentions", () => {
  it("builds the prompt from fixed framing, the question and the selected SQL only", () => {
    expect(buildDBeaverPrompt(question)).toBe(
      [
        "A person selected this SQL in DBeaver (sqlite dialect) and asked you about it.",
        "Answer in plain text. You have no connection, query results or schema, so do not claim to run anything.",
        "",
        "Question: Why is this slow?",
        "",
        "```sql",
        "select * from orders where total > 100",
        "```",
      ].join("\n"),
    );
  });

  it("uses a default question and keeps backticks in SQL from closing the fence", () => {
    const prompt = buildDBeaverPrompt({
      ...question,
      dialect: "",
      question: "",
      sql: "select '```'",
    });
    expect(prompt).toContain("Question: Explain this SQL and point out any problems.");
    expect(prompt).toContain("````sql\nselect '```'\n````");
    expect(prompt).not.toContain("dialect");
  });

  it("sends @ script commands and variables exactly as selected", () => {
    const sql = "@set min = 100\nselect * from orders where total > ${min};";
    expect(buildDBeaverPrompt({ ...question, sql })).toContain(`\n${sql}\n`);
  });

  it("drops every field except the allowed ones", () => {
    const parsed = parseDBeaverMention({
      ...question,
      connection: "prod-warehouse",
      jdbcUrl: "jdbc:postgresql://db.internal/app",
      user: "admin",
      password: "hunter2",
      rows: [[1, 2]],
      schema: "public",
    });
    expect(parsed).toEqual(question);
    expect(JSON.stringify(parsed)).not.toMatch(/prod-warehouse|jdbc|hunter2|admin|public/);
  });

  it("refuses malformed or oversized questions", () => {
    expect(parseDBeaverMention(null)).toBeNull();
    expect(parseDBeaverMention({ ...question, sql: "" })).toBeNull();
    expect(parseDBeaverMention({ ...question, sql: "   " })).toBeNull();
    expect(parseDBeaverMention({ ...question, sql: "x".repeat(6001) })).toBeNull();
    expect(parseDBeaverMention({ ...question, sql: "select 1\u0000" })).toBeNull();
    expect(parseDBeaverMention({ ...question, question: "q".repeat(501) })).toBeNull();
    expect(parseDBeaverMention({ ...question, deliveryId: 5 })).toBeNull();
    expect(
      parseDBeaverMention({ ...question, dialect: "jdbc:sqlite:/Users/me/x.db" })?.dialect,
    ).toBe("");
  });

  it("delivers to the chosen local assistant and writes the reply back", async () => {
    const replies: unknown[] = [];
    const deliver = vi.fn(async (_id, _key, mention) => {
      mention.response?.send("It scans the whole table.");
      return true;
    });
    const ok = await deliverDBeaverMention(
      { ...question, connection: "prod" },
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
      "dbeaver",
      DBEAVER_SELECTION_KEY,
      expect.objectContaining({
        handle: "claude",
        deliveryId: "d1",
        prompt: buildDBeaverPrompt(question),
      }),
    );
    expect(JSON.stringify(deliver.mock.calls)).not.toContain("prod");
    expect(replies).toEqual([
      {
        deliveryId: "d1",
        threadId: "d1",
        text: "It scans the whole table.",
        assistantName: "Claude",
      },
    ]);
  });

  it("hands nothing to the assistant once the assistant is turned off", async () => {
    const deliver = vi.fn(async () => true);
    const controller = new AbortController();
    controller.abort();
    const ok = await deliverDBeaverMention(question, {
      signal: controller.signal,
      environmentId: ENV_ID,
      apis: {
        workspaceAppAssistantMentions: () => ({
          environmentId: ENV_ID,
          assistants: [{ handle: "claude", name: "Claude" }],
          deliver,
        }),
      },
      postReply: async () => {},
    });
    expect(ok).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("answers with an error when the assistant is gone or delivery fails", async () => {
    const replies: Array<{ error?: boolean | undefined }> = [];
    const post = async (payload: { error?: boolean | undefined }) => void replies.push(payload);
    const gone = await deliverDBeaverMention(question, {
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
    const failed = await deliverDBeaverMention(question, {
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
    const ok = await deliverDBeaverMention(
      { ...question, sql: "" },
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
