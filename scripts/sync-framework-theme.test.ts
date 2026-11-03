import { describe, expect, it } from "vite-plus/test";
import {
  loadFrameworkSource,
  parseFrameworkTokens,
  syncFrameworkTheme,
} from "./sync-framework-theme.ts";
import { FRAMEWORK_THEME_TOKENS } from "@t3tools/shared/themePalettes";

describe("framework token source contract", () => {
  it("matches the current framework file (set FRAMEWORK_THEME_SOURCE for an offline checkout)", async () => {
    const source = process.env.FRAMEWORK_THEME_SOURCE;
    if (source) {
      expect(parseFrameworkTokens(await loadFrameworkSource(source))).toEqual(
        FRAMEWORK_THEME_TOKENS,
      );
      await syncFrameworkTheme(source, true);
    } else {
      // CI and standalone runs compare the public framework file rather than a second copied fixture.
      await syncFrameworkTheme(
        "https://raw.githubusercontent.com/BuilderIO/agent-native/main/packages/core/src/templates/default/app/global.css",
        true,
      );
    }
  });
  it("rejects a missing source appearance instead of silently keeping stale colors", () => {
    expect(() => parseFrameworkTokens(":root { --background: 0 0% 100%; } ")).toThrow();
  });
});

it("rejects an upstream rename of a consumed token", () => {
  const source = Object.entries(FRAMEWORK_THEME_TOKENS)
    .map(
      ([mode, tokens]) =>
        `${mode === "light" ? ":root" : ".dark"} {${Object.entries(tokens)
          .filter(([key]) => key !== "primary")
          .map(
            ([key, value]) => `--${key}: ${value.startsWith("hsl(") ? value.slice(4, -1) : value};`,
          )
          .join("\n")}}`,
    )
    .join("\n");
  expect(() => parseFrameworkTokens(source)).toThrow("Missing framework token: primary");
});
