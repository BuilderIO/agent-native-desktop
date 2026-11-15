import { expect, it } from "vite-plus/test";
import { AGENT_NATIVE_THEME } from "../../themePalette";
import { getThemeCardDefinition, STANDARD_THEME_CARDS } from "./ThemePreviewCircles";

it("keeps the framework and classic palette choices distinct without changing their ids", () => {
  const cards = [getThemeCardDefinition(AGENT_NATIVE_THEME), ...STANDARD_THEME_CARDS];

  expect(cards.map(({ id }) => id)).toEqual(["agent-native", "default"]);
  expect(cards.map(({ label }) => label)).toEqual(["Agent-Native", "Classic"]);
  expect(new Set(cards.map(({ label }) => label)).size).toBe(cards.length);
  expect(cards.map(({ previews }) => previews.map(({ mode }) => mode))).toEqual([
    ["light", "dark"],
    ["light", "dark"],
  ]);
});
