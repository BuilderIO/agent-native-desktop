export const brand = {
  name: "Agent-Native",
  appId: "com.agentnative.app",
  scheme: "agentnative-app",
  credit: "Built on T3 Code (MIT). Copyright (c) 2026 T3 Tools Inc.",
} as const;

// Ad-hoc macOS builds get their own product name. Electron derives the Safe Storage
// Keychain service from CFBundleName at native startup and finds its helpers as
// "<CFBundleName> Helper", so the bundle, executable and helpers must all carry it.
export const adHocProductName = `${brand.name} Dev`;

// Only product copy is replaced. Protocols, storage keys, package names and cloud
// endpoints have independent semantics and cannot safely be relabelled.
export const replacements: readonly (readonly [string, string])[] = [
  ["Agent-Native T3 Proof", brand.name],
  ["T3 Code Nightly", "Agent-Native Nightly"],
  ["T3 Code Beta", "Agent-Native Beta"],
  ["T3 Code Desktop", "Agent-Native Desktop"],
  ["T3 Code Web", "Agent-Native Web"],
  ["T3 Code", brand.name],
];
