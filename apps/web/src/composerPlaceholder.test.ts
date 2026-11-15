import { expect, it } from "vite-plus/test";
import { DEFAULT_COMPOSER_PLACEHOLDER } from "./composerPlaceholder";

it("keeps the composer placeholder short and plain", () => {
  // Steve 11/4: "i don't love this logn placeholder. just make it say ask anything ideally".
  expect(DEFAULT_COMPOSER_PLACEHOLDER).toBe("Ask anything");
});

it("has no second punctuation variant", () => {
  expect(DEFAULT_COMPOSER_PLACEHOLDER).not.toMatch(/\.\.\.|\.\s*@/);
});
