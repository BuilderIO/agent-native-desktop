import { assert, it } from "@effect/vitest";

import {
  INLINE_APP_HEIGHT_MESSAGE,
  INLINE_APP_THEME_MESSAGE,
  inlineAppHeightFromMessage,
  inlineAppThemeUpdate,
  isInlineAppThemeUpdate,
} from "./inlineApp.ts";

it("reads only an inline app's height message and keeps it in bounds", () => {
  const type = INLINE_APP_HEIGHT_MESSAGE;
  assert.strictEqual(inlineAppHeightFromMessage({ type, height: 240.2 }), 241);
  assert.strictEqual(inlineAppHeightFromMessage({ type, height: 20 }), 80);
  assert.strictEqual(inlineAppHeightFromMessage({ type, height: 9_000 }), 720);
  for (const other of [
    null,
    "240",
    { height: 240 },
    { type },
    { type, height: "240" },
    { type, height: NaN },
  ]) {
    assert.isNull(inlineAppHeightFromMessage(other));
  }
});

it("builds and validates inline app theme update messages", () => {
  const dark = inlineAppThemeUpdate("dark");
  const light = inlineAppThemeUpdate("light");
  assert.deepStrictEqual(dark, {
    type: INLINE_APP_THEME_MESSAGE,
    theme: "dark",
    isDark: true,
  });
  assert.deepStrictEqual(light, {
    type: INLINE_APP_THEME_MESSAGE,
    theme: "light",
    isDark: false,
  });
  assert.isTrue(isInlineAppThemeUpdate(dark));
  assert.isTrue(isInlineAppThemeUpdate(light));
  for (const invalid of [
    null,
    "dark",
    { type: INLINE_APP_THEME_MESSAGE, theme: "dark", isDark: false },
    { type: INLINE_APP_THEME_MESSAGE, theme: "light", isDark: true },
    { type: INLINE_APP_THEME_MESSAGE, theme: "system", isDark: false },
    { type: "other", theme: "dark", isDark: true },
  ]) {
    assert.isFalse(isInlineAppThemeUpdate(invalid));
  }
});
