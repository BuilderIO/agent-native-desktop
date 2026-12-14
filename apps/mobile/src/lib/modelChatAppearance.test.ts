import { describe, expect, it } from "vite-plus/test";
import { readDefaultMobileThemeVariables } from "./mobileTheme.test-support";
import { themeColorContrastRatio } from "./mobileTheme";
import { modelChatStyle } from "@t3tools/shared/model";
import { chatThemeVariables } from "./modelChatAppearance";

describe("chat appearance", () => {
  it("follows the active model even on a shared provider, without carrying over the last style", () => {
    const models = [
      "anthropic/claude-sonnet-5-5",
      "openai/gpt-6.3-astra",
      "gemini-4-neon",
      "claude-opus-5-5",
    ];
    expect(models.map((model) => modelChatStyle(model, "pi"))).toEqual([
      "claude",
      "chatgpt",
      undefined,
      "claude",
    ]);
    expect(modelChatStyle("gpt-5.5", "claudeAgent")).toBe("chatgpt");
    expect(modelChatStyle("claude-haiku-5", "codex")).toBe("claude");
    expect(modelChatStyle("auto", "claudeAgent")).toBe("claude");
    expect(modelChatStyle("default", "codex")).toBe("chatgpt");
    expect(modelChatStyle("default", "agent-native")).toBeUndefined();
  });

  it.each(["light", "dark"] as const)(
    "keeps text and controls readable in %s without changing other surfaces",
    (mode) => {
      const base = Object.freeze(readDefaultMobileThemeVariables(mode));
      for (const family of ["claude", "chatgpt"] as const) {
        const colors = chatThemeVariables(base, mode, family);
        for (const [text, background] of [
          ["--color-primary-foreground", "--color-primary"],
          ["--color-primary-text", "--color-screen"],
          ["--color-md-body", "--color-thread-canvas"],
          ["--color-user-bubble-foreground", "--color-user-bubble"],
        ] as const) {
          expect(themeColorContrastRatio(colors[text], colors[background])).toBeGreaterThanOrEqual(
            4.5,
          );
        }
        expect(colors["--color-danger"]).toBe(base["--color-danger"]);
        expect(colors["--color-drawer"]).toBe(base["--color-drawer"]);
      }
    },
  );
});
