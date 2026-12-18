import { expect, it } from "vite-plus/test";
import { unbuiltTurnReason } from "./sourceTurn";

it("builds only a turn that started from a confirmed clean checkout", () => {
  expect(unbuiltTurnReason({ digest: "" })).toBeNull();
});
it("reports a missing or timed-out baseline as unknown, never as a source change", () => {
  expect(unbuiltTurnReason(null)).toBe("unknown");
  expect(unbuiltTurnReason({ digest: null })).toBe("unknown");
});
it("reports earlier unsaved work as dirty so it is left untouched", () => {
  expect(unbuiltTurnReason({ digest: "abc" })).toBe("dirty");
});
