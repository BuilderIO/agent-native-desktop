import type { ModelChatStyle } from "@t3tools/shared/model";
import {
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeVariables,
} from "./mobileTheme";
import { providerColors } from "../features/usage/providerColors";

export function chatThemeVariables(
  base: MobileThemeVariables,
  appearance: MobileThemeAppearance,
  style: ModelChatStyle,
): MobileThemeVariables {
  const dark = appearance === "dark";
  const warm = style === "claude";
  const canvas = warm ? (dark ? "#262624" : "#faf9f5") : dark ? "#212121" : "#ffffff";
  const bubble = warm ? (dark ? "#393935" : "#f0eee6") : dark ? "#303030" : "#f4f4f4";
  const surface = warm ? (dark ? "#30302e" : "#ffffff") : dark ? "#303030" : "#ffffff";
  const ink = warm ? (dark ? "#f0eee6" : "#292821") : dark ? "#f5f5f5" : "#171717";
  const accent = warm ? providerColors(appearance).claude : ink;
  const onAccent = dark ? "#171717" : "#ffffff";
  const primary = themeColorWithContrast(accent, onAccent);
  return {
    ...base,
    "--color-screen": canvas,
    "--color-thread-canvas": canvas,
    "--color-composer-panel": themeColorWithAlpha(canvas, dark ? 0.92 : 0.88),
    "--color-composer-surface": surface,
    "--color-composer-border": themeColorWithAlpha(ink, 0.15),
    "--color-user-bubble": bubble,
    "--color-user-bubble-foreground": ink,
    "--color-user-bubble-foreground-muted": themeColorWithAlpha(ink, 0.78),
    "--color-md-body": ink,
    "--color-md-strong": ink,
    "--color-primary": primary,
    "--color-primary-foreground": onAccent,
    "--color-primary-text": themeColorWithContrast(accent, [canvas, bubble, surface]),
  };
}
