import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { AgentNativeAppsToolkit } from "./tools.ts";

it("advertises selection opacity as an optional number between zero and one", () => {
  const tool = AgentNativeAppsToolkit.tools.agent_native_edit_selection;
  const schema = advertisedJsonSchema(tool);
  expect(schema).toHaveProperty("properties.opacity", { type: "number", minimum: 0, maximum: 1 });
  expect(schema.required).not.toContain("opacity");

  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(tool.parametersSchema));
  const rename = { target: "12345678-abcd-4000-8012-123456789012", name: "Morning sun" };
  expect(decode(rename)).toEqual(rename);
  for (const opacity of [0, 0.85, 1]) {
    const edit = { ...rename, opacity };
    expect(decode(edit)).toEqual(edit);
  }
  for (const opacity of [-0.01, 1.01, NaN, Infinity, -Infinity, "0.85", "85%", "Infinity", "NaN"]) {
    expect(() => decode({ ...rename, opacity })).toThrow();
  }
});

it("rejects malformed scene edits before they reach the editor", () => {
  const decode = Schema.decodeUnknownSync(
    Schema.toCodecJson(AgentNativeAppsToolkit.tools.agent_native_update_elements.parametersSchema),
  );
  const ok = { elements: [{ id: "code", backgroundColor: "#112233", customData: { a: 1 } }] };
  expect(decode(ok)).toEqual(ok);
  for (const elements of [[], [{ id: "bad id" }], [{ id: "a", strokeColor: "red" }]]) {
    expect(() => decode({ elements })).toThrow();
  }
  const color = Schema.decodeUnknownSync(
    Schema.toCodecJson(
      AgentNativeAppsToolkit.tools.agent_native_set_canvas_background.parametersSchema,
    ),
  );
  expect(color({ color: "transparent" })).toEqual({ color: "transparent" });
  expect(() => color({ color: "blue" })).toThrow();
});
