// The picker's model rows show the model creator's mark, not the reseller's, except on the provider tabs where the
// provider's own mark still names the tab (Steve 11/5).
import { expect, it } from "vite-plus/test";

import { isCreatorlessModel, resolveModelCreatorFamily } from "./modelCreatorFamily";

it("resolves the creator from the model's own slug and name", () => {
  const cases: ReadonlyArray<[string, string, string | null]> = [
    ["claude-opus-5-5", "Claude Opus 5.5", "anthropic"],
    ["claude-haiku-4-5", "Claude Haiku 4.5", "anthropic"],
    ["claude-sonnet-5", "Claude Sonnet 5", "anthropic"],
    ["gpt-5.5", "GPT-5.5", "openai"],
    ["gpt-5.4-mini", "GPT-5.4 Mini", "openai"],
    ["gpt-6-astra", "GPT-6 Astra", "openai"],
    ["codex-spark", "Codex Spark", "openai"],
    ["o3", "o3", "openai"],
    ["gemini-3.8-flash-high", "Gemini 3.8 Flash High", "google"],
    ["gemini-pro-agent", "Gemini Pro Agent", "google"],
    // Nothing to attribute: these keep the mark the row already had.
    ["pi/default", "Pi default", null],
    ["auto", "Auto", null],
    ["some-custom-model", "Some custom model", null],
    ["", "", null],
  ];
  for (const [slug, name, expected] of cases) {
    expect(resolveModelCreatorFamily({ slug, name }), slug + " / " + name).toBe(expected);
  }
});

it("reads the name when the slug says nothing", () => {
  expect(resolveModelCreatorFamily({ slug: "x-1", name: "Claude Fable 5.1" })).toBe("anthropic");
  expect(resolveModelCreatorFamily({ slug: "x-2", name: "Gemini 3.1 Pro" })).toBe("google");
});

it("does not read a family out of an unrelated word", () => {
  // "gpt" inside a longer word, or a slug that merely contains a family name in the middle.
  expect(
    resolveModelCreatorFamily({ slug: "aggregated-1", name: "Aggregator default" }),
  ).toBeNull();
  expect(resolveModelCreatorFamily({ slug: "claudette", name: "Claudette" })).toBeNull();
});

it("marks the routes that belong to no creator", () => {
  expect(isCreatorlessModel({ slug: "auto", name: "Auto" })).toBe(true);
  expect(isCreatorlessModel({ slug: "pi/default", name: "Pi default" })).toBe(true);
  expect(isCreatorlessModel({ slug: "claude-opus-5-5", name: "Claude Opus 5.5" })).toBe(false);
});
