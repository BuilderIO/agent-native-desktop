import { describe, expect, it } from "vite-plus/test";
import { AGENT_NATIVE_THEME, BUILT_IN_THEMES, RESERVED_THEME_IDS } from "./themePalettes.js";

describe("framework shell theme", () => {
  it("offers both framework appearances alongside the previous themes", () => {
    expect(AGENT_NATIVE_THEME.id).toBe("agent-native");
    expect(BUILT_IN_THEMES.map((theme) => theme.id)).toEqual([
      "t3-chat",
      "grove",
      "ocean",
      "ember",
      "iris",
    ]);
    expect(RESERVED_THEME_IDS.has("agent-native")).toBe(true);
    expect(AGENT_NATIVE_THEME.colors.canvas).toBe("hsl(0 0% 100%)");
    expect(AGENT_NATIVE_THEME.variants?.dark?.canvas).toBe("hsl(0 0% 13%)");
    expect(AGENT_NATIVE_THEME.variants?.dark?.surface).toBe("hsl(0 0% 15%)");
    expect(AGENT_NATIVE_THEME.variants?.dark?.sidebar).toBe("hsl(0 0% 10%)");
    expect(AGENT_NATIVE_THEME.colors.errorForeground).toBe(AGENT_NATIVE_THEME.colors.error);
    expect(BUILT_IN_THEMES.some((theme) => theme.id === "t3-chat")).toBe(true);
  });
});
