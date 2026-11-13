import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AppUpdateSuggestion, WorkspaceAppTurnGrantResult } from "./agentNativeApps.ts";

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

it("accepts only 1 to 512 visible ASCII characters without spaces for turn grants", () => {
  const decode = Schema.decodeUnknownSync(WorkspaceAppTurnGrantResult);
  for (const grantId of ["!", "~", "x".repeat(512), "!~opaque-123"])
    expect(decode({ grantId })).toEqual({ grantId });
  for (const grantId of [
    "",
    " ",
    " padded ",
    "a b",
    "☃",
    "a\u0000b",
    "a\tb",
    "a\r\nb",
    "a\n",
    "a\r",
    "a\r\n",
    "\x7f",
    "x".repeat(513),
  ])
    expect(() => decode({ grantId })).toThrow();
});
