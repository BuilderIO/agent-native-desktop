// oxlint-disable effecttsgo/node-builtin-import -- pure module under test, no host filesystem.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";

import { PRODUCT_WIDGET_IDS, isProductWidgetEnabled, setProductWidgetEnabled } from "./enabled.ts";

NodeTest.test("product widgets default to on with no UI", () => {
  for (const id of PRODUCT_WIDGET_IDS) NodeAssert.equal(isProductWidgetEnabled(id), true);
});

NodeTest.test("a widget can be turned off and back on", () => {
  setProductWidgetEnabled("clips", false);
  NodeAssert.equal(isProductWidgetEnabled("clips"), false);
  NodeAssert.equal(isProductWidgetEnabled("voice"), true);
  setProductWidgetEnabled("clips", true);
  NodeAssert.equal(isProductWidgetEnabled("clips"), true);
});
