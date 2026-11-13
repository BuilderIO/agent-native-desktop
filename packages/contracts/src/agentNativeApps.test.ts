import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AppUpdateSuggestion } from "./agentNativeApps.ts";

it("validates suggestion bounds and question labels without changing the request", () => {
  const decode = Schema.decodeUnknownSync(AppUpdateSuggestion);
  const valid = {
    label: "Add a GitHub filter?",
    prompt: "Save a GitHub notifications split in Mail.",
  };
  expect(decode(valid)).toEqual(valid);
  expect(decode({ label: `Add ${"x".repeat(55)}?`, prompt: "x".repeat(300) }).prompt).toHaveLength(
    300,
  );
  for (const invalid of [
    { ...valid, label: "Save a filter?" },
    { ...valid, label: "Add a filter" },
    { ...valid, label: "Add a\nfilter?" },
    { ...valid, label: `Add ${"x".repeat(56)}?` },
    { ...valid, prompt: " " },
    { ...valid, prompt: "x".repeat(301) },
  ])
    expect(() => decode(invalid)).toThrow();
});
