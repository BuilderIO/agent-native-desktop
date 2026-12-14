import { expect, it } from "vite-plus/test";

import { descriptionFor, summaryFor } from "./storeDescriptions";

const t3Kinds = [
  "simple-sidebar",
  "browser-element-picker",
  "agent-inbox",
  "inbox",
  "sidebar",
  "rows",
  "titles",
  "stay",
  "corners",
  "scrollbar",
];

it.each(t3Kinds)("%s has a one-line summary", (kind) => {
  const summary = summaryFor(kind);
  expect(summary).toBeDefined();
  expect(summary!.length).toBeLessThanOrEqual(64);
  expect(summary!.match(/[.!?]/g)).toHaveLength(1);
  const detail = descriptionFor(kind);
  if (detail) expect(detail.length).toBeGreaterThan(summary!.length);
});
