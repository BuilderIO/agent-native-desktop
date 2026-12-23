// oxlint-disable effecttsgo/node-builtin-import -- Reads the bundled vocabulary.
import * as NodeFS from "node:fs";

import { expect, it } from "@effect/vitest";

import { makeBertTokenizer } from "./BertTokenizer.ts";
// Ids from Hugging Face `tokenizers` 0.23.1 with truncation at 384, over made-up text.
import cases from "./BertTokenizer.fixture.json" with { type: "json" };

const encode = makeBertTokenizer(
  JSON.parse(
    NodeFS.readFileSync(new URL("../../precision-model/tokenizer.json", import.meta.url), "utf8"),
  ),
);

it("matches the Python tokenizer id for id", () => {
  expect(cases.map(({ text }) => encode(text, 384))).toEqual(cases.map(({ ids }) => ids));
});
