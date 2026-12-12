import { parseAppUrlOverrides } from "@agent-native/shell/appUrlOverrides";

export function smokeAppUrlOverridesResponse(
  smokeMode: boolean,
  overrides: string | undefined,
): Record<string, string> {
  if (!smokeMode) return {};
  try {
    return Object.fromEntries(parseAppUrlOverrides(overrides ?? ""));
  } catch {
    return {};
  }
}
