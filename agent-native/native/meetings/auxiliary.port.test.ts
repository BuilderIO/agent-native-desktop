// Port acceptance for the meeting auxiliary pages, written before the port so it fails first on the property that changes.
// Every kind renders through page(), so one assertion covers all eight.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { page } from "./auxiliary.ts";
import { surfaceStyles } from "./surface-styles.ts";

NodeTest.test("the auxiliary page embeds the shared surface stylesheet", () => {
  NodeAssert.ok(
    page("<p>inner</p>").includes(surfaceStyles),
    "the page must embed the shared surface stylesheet instead of hand-writing its own",
  );
});

NodeTest.test(
  "the auxiliary page keeps its own contract: variant body class and strict CSP",
  () => {
    const error = page("<p>inner</p>", "error");
    NodeAssert.ok(
      error.includes('<body class="error">'),
      "the variant still becomes the body class",
    );
    NodeAssert.ok(error.includes("default-src 'none'"), "the page keeps its strict CSP");
    NodeAssert.ok(page("<p>inner</p>").includes("<body>"), "no variant means no class");
  },
);
