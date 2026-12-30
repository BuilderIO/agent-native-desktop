import { isUtf8 } from "node:buffer";

export const brand = {
  name: "Agent-Native",
  appId: "com.agentnative.app",
  scheme: "agentnative-app",
  credit: "Built on T3 Code (MIT). Copyright (c) 2026 T3 Tools Inc.",
} as const;

// Ad-hoc macOS builds get their own product name. Electron derives the Safe Storage
// Keychain service from CFBundleName at native startup and finds its helpers as
// "<CFBundleName> Helper", so CFBundleName/CFBundleDisplayName and the four helpers carry
// it. The main executable stays "Agent-Native" (mac.executableName).
export const adHocProductName = `${brand.name} Dev`;

// Only product copy is replaced. Protocols, storage keys, package names and cloud
// endpoints have independent semantics and cannot safely be relabelled.
export const replacements: readonly (readonly [string, string])[] = [
  // The upstream CLI uses this hint for both missing previews and missing archives.
  [
    "your GitHub token has access to pingdotgg/t3code",
    "your GitHub token can read the release repository",
  ],
  ["Agent-Native T3 Proof", brand.name],
  ["T3 Code Nightly", "Agent-Native Nightly"],
  ["T3 Code Beta", "Agent-Native Beta"],
  ["T3 Code Desktop", "Agent-Native Desktop"],
  ["T3 Code Web", "Agent-Native Web"],
  ["T3 Code", brand.name],
];

// Minified JavaScript can contain literal NUL separators in strings and template literals.
// Never rewrite an invalid UTF-8 payload or a binary plist.
export function isBrandTextFile(path: string, data: Buffer) {
  return isUtf8(data) && (!data.includes(0) || /\.[cm]?js$/i.test(path));
}
