import { describe, expect, it } from "vite-plus/test";

import { ASSISTANT_NAME_POOL, nextAssistantName } from "./assistantName.js";

describe("nextAssistantName", () => {
  it("selects an unused curated name", () => {
    const name = nextAssistantName([{ name: "Nova" }]);
    expect(ASSISTANT_NAME_POOL).toContain(name);
    expect(name).not.toBe("Nova");
  });

  it("adds a numeric suffix only when every curated name is taken", () => {
    const name = nextAssistantName(ASSISTANT_NAME_POOL.map((name) => ({ name })));
    expect(name).toMatch(
      /^(Nova|Atlas|Sage|Milo|Cleo|Juno|Wren|Sora|River|Lumi|Koda|Theo|Iris|Quinn|Aria|Felix) 2$/,
    );
  });
});
