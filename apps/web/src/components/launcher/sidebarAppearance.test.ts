import { expect, it } from "vite-plus/test";
import { sidebarAppearance } from "./sidebarAppearance";
it("follows the actual chat driver including registry agents", () => {
  expect(sidebarAppearance("auto", "claudeAgent")).toMatchObject({
    appearance: "claude",
    showAcp: false,
  });
  expect(sidebarAppearance("auto", "acpRegistry", "claude-code")).toMatchObject({
    appearance: "claude",
    showAcp: true,
  });
  expect(sidebarAppearance("auto", "codex").appearance).toBe("chatgpt");
  expect(sidebarAppearance("auto", "acpRegistry", "custom").appearance).toBeNull();
  expect(sidebarAppearance("auto", null).appearance).toBeNull();
});
it("keeps style overrides separate from the connection", () => {
  expect(sidebarAppearance("native", "codex").appearance).toBeNull();
  expect(sidebarAppearance("claude", "acpRegistry", "codex-acp")).toEqual({
    appearance: "claude",
    showAcp: false,
    override: true,
  });
});
