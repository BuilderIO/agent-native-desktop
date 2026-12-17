import { expect, it } from "vite-plus/test";
import { localWebAsk } from "./localWebAsks";

it("builds an editable prompt that carries only the selected text", () => {
  const ask = localWebAsk("memos", "summarize", "Buy milk\nCall Sam");
  expect(ask?.app).toBe("Memos");
  expect(ask?.prompt).toContain("Buy milk\nCall Sam");
  expect(ask?.prompt).toContain("only have this text");
});

it("fences selected text that itself contains code fences", () => {
  const ask = localWebAsk("memos", "action-items", "a ```` b");
  expect(ask?.prompt).toContain("`````\na ```` b\n`````");
});

it("caps the selection and refuses actions an app does not offer", () => {
  expect(localWebAsk("memos", "summarize", "x".repeat(20_000))!.prompt.length).toBeLessThan(6_500);
  expect(localWebAsk("memos", "delete-everything", "x")).toBeNull();
  expect(localWebAsk("code-server", "summarize", "x")).toBeNull();
});
