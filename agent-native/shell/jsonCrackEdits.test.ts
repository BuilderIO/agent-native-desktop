import { expect, test } from "vite-plus/test";
import { createJsonPatch, findJsonOutliers } from "./jsonCrackEdits.ts";

test("creates escaped JSON pointers and orders array edits safely", () => {
  expect(
    createJsonPatch({ "a/b~": [1, 2, 3], unused: true }, { "a/b~": [4], added: null }),
  ).toEqual([
    { op: "remove", path: "/unused" },
    { op: "replace", path: "/a~1b~0/0", value: 4 },
    { op: "remove", path: "/a~1b~0/2" },
    { op: "remove", path: "/a~1b~0/1" },
    { op: "add", path: "/added", value: null },
  ]);
  expect(createJsonPatch([1], [1, null])).toEqual([{ op: "add", path: "/-", value: null }]);
  expect(createJsonPatch({ value: 1 }, [1])).toEqual([{ op: "replace", path: "", value: [1] }]);
  expect(createJsonPatch({ value: [1] }, { value: [1] })).toEqual([]);
});

test("finds array object indices with missing keys or mixed field types", () => {
  expect(findJsonOutliers([{ name: "A" }, { name: "B", age: 21 }, 5])).toEqual([0]);
  expect(findJsonOutliers([{ items: [] }, { items: null }, { items: {} }])).toEqual([0, 1, 2]);
  expect(findJsonOutliers([{ name: "A" }, { name: "B" }])).toEqual([]);
});
