// oxlint-disable effecttsgo/node-builtin-import -- boundary requires this outside Effect
import * as NodeFS from "node:fs";

import { expect, it } from "vite-plus/test";

// The sidebar's edge must be a real border, not a tint composited over the window background (Steve 11/5). Read from the
// stylesheet because the bundler hides the color-mix behind an @supports fallback.
const css = NodeFS.readFileSync(new URL("../index.css", import.meta.url), "utf8");

/** The declaration block for a selector, brace-counted so a nested `@variant` block is included. */
const blockFor = (selector: string): string => {
  const found = css.indexOf(selector);
  if (found < 0) return "";
  // A selector list or a variant suffix may follow the selector, so the block starts at the next brace.
  const start = css.indexOf("{", found);
  if (start < 0) return "";
  let depth = 0;
  for (let index = start; index < css.length; index += 1) {
    const char = css[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, index + 1);
    }
  }
  return "";
};

const borderColourLines = (block: string): string[] =>
  block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("border-color:"));

it("the sidebar's default border composites over the sidebar, never over the window", () => {
  const declared = borderColourLines(blockFor("html[data-theme-id] [data-app-sidebar]")).filter(
    (line) => line.includes("contrast-sidebar-foreground"),
  );
  expect(
    declared.length,
    "the sidebar default border-color must still be declared",
  ).toBeGreaterThan(0);
  for (const line of declared) {
    expect(line, "still mixes over transparent: " + line).not.toMatch(/,\s*transparent\s*\)/);
    expect(line, "must mix over the sidebar surface: " + line).toContain("var(--sidebar)");
  }
});

it("the sidebar/chat divider is painted with the opaque sidebar border token", () => {
  const declared = borderColourLines(
    blockFor('html[data-theme-id] [data-slot="sidebar-container"]'),
  );
  expect(declared.length, "the container divider must be declared").toBeGreaterThan(0);
  const tokenRule = declared.some((line) => line.includes("var(--sidebar-border)"));
  expect(
    tokenRule,
    "expected border-color: var(--sidebar-border) on [data-slot=sidebar-container]",
  ).toBe(true);
  for (const line of declared) {
    expect(line, "a translucent divider composites over the window: " + line).not.toMatch(
      /color-mix\([^)]*transparent/,
    );
  }
});
