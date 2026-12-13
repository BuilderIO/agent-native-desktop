import { expect, it } from "vite-plus/test";
import { readVariants } from "./FigcraftReview";
it("accepts only a complete set of bounded background and width suggestions", () => {
  expect(readVariants("360px · #225588\n- 390px · #abcdef")).toEqual([
    { width: 360, fill: "#225588" },
    { width: 390, fill: "#abcdef" },
  ]);
  for (const text of [
    "",
    "320px · #111111\nmore text",
    "4500px · #000000",
    "140px · #654321",
    "320px · red",
    "360px · #123456\n".repeat(4),
  ])
    expect(readVariants(text)).toEqual([]);
});
