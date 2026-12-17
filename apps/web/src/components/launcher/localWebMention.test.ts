import { expect, it, vi } from "vite-plus/test";
import { deliverLocalWebMention, localWebAssistants } from "./localWebMention";

vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "env-1" }));

const assistant = { handle: "scout", name: "Scout" };

it("lists each assistant once, preferring editor recipients", () => {
  const roster = localWebAssistants({
    workspaceAppAssistantMentions: () => ({
      assistants: [assistant],
      editorRecipients: [assistant, { handle: "SCOUT", name: "Scout again" }],
      deliver: vi.fn(),
    }),
  });
  expect(roster).toEqual([assistant]);
});

it("sends one confirmed prompt through the editor mention path", async () => {
  const deliver = vi.fn(async () => true);
  const ok = await deliverLocalWebMention({ id: "memos", name: "Memos" }, assistant, " Hello ", {
    workspaceAppAssistantMentions: () => ({ assistants: [assistant], deliver }),
  });
  expect(ok).toBe(true);
  expect(deliver).toHaveBeenCalledTimes(1);
  const [appId, appKey, mention] = deliver.mock.calls[0] as unknown as [
    string,
    string,
    { prompt: string },
  ];
  expect([appId, appKey, mention.prompt]).toEqual(["memos", "editor:memos", "Hello"]);
});

it("sends nothing for an empty prompt or when no assistant target exists", async () => {
  const deliver = vi.fn(async () => true);
  const apis = { workspaceAppAssistantMentions: () => ({ assistants: [assistant], deliver }) };
  expect(await deliverLocalWebMention({ id: "memos", name: "Memos" }, assistant, "  ", apis)).toBe(
    false,
  );
  expect(
    await deliverLocalWebMention({ id: "memos", name: "Memos" }, assistant, "Hi", {
      workspaceAppAssistantMentions: () => null,
    }),
  ).toBe(false);
  expect(deliver).not.toHaveBeenCalled();
});
