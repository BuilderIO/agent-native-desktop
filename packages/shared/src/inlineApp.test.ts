import { assert, it } from "@effect/vitest";

import { INLINE_APP_HEIGHT_MESSAGE, inlineAppHeightFromMessage } from "./inlineApp.ts";

it("reads only an inline app's height message and keeps it in bounds", () => {
  const type = INLINE_APP_HEIGHT_MESSAGE;
  assert.strictEqual(inlineAppHeightFromMessage({ type, height: 240.2 }), 241);
  assert.strictEqual(inlineAppHeightFromMessage({ type, height: 20 }), 160);
  assert.strictEqual(inlineAppHeightFromMessage({ type, height: 9_000 }), 560);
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
