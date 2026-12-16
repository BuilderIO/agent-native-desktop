import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";

// The selection context is built inside FigCraft's embedded page script, which ships as a patch.
const patch = NodeFS.readFileSync(
  new URL("../../../../../agent-native/mods/figcraft/001-native.patch", import.meta.url),
  "utf8",
);
function pageFunction(name: string) {
  const match = patch.match(new RegExp(`^\\+  function ${name}[\\s\\S]*?^\\+  }$`, "m"));
  if (!match) throw new Error(`${name} missing from the FigCraft page script`);
  return match[0].replace(/^\+/gm, "");
}
const { colorsOf, selectionContext } = new Function(
  `${pageFunction("colorsOf")}\n${pageFunction("selectionContext")}\nreturn { colorsOf, selectionContext };`,
)() as {
  colorsOf: (node: unknown) => Record<string, string>;
  selectionContext: (item: unknown, colors: Record<string, string>) => Record<string, unknown>;
};

const rectangle = {
  kind: "rectangle",
  title: "Rectangle 2",
  metadata: { count: 1, width: 309, height: 192 },
};

it("sends fill and stroke hex colors with the FigCraft selection", () => {
  const colors = colorsOf({
    fills: [{ type: "solid", color: "#d9d9d9" }],
    strokes: [{ type: "solid", color: "#000000", visible: true }],
  });
  expect(selectionContext(rectangle, colors)).toEqual({
    kind: "rectangle",
    title: "Rectangle 2",
    count: 1,
    width: 309,
    height: 192,
    fill: "#D9D9D9",
    stroke: "#000000",
  });
});

it("omits colors when the node has no visible solid paint", () => {
  expect(
    colorsOf({ fills: [{ type: "image" }], strokes: [{ type: "solid", visible: false }] }),
  ).toEqual({});
  expect(selectionContext(rectangle, {})).not.toHaveProperty("fill");
});
