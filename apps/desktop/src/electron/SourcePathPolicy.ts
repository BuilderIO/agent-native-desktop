import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import { skylineProtectedPaths } from "@agent-native/shell/skylineSource";

// The web client, the server and the packages they share. A file outside apps/web makes the edition
// build its own server too.
const t3FilePattern =
  /^(?:apps\/(?:web|server)|packages\/[\w-]+)\/src\/(?:[\w@+-][\w.@+-]*\/)*[\w@+-][\w.@+-]*\.(?:tsx?|css|json|md)$/;
// A database migration would leave the chat data unreadable to stock T3 after an undo.
const t3Migrations = /^apps\/server\/src\/persistence\/Migrations(?:\/|\.ts$)/;

const rustAllowedExtensions = /\.(?:rs|html|js|mjs|css|json|svg|wgsl|txt|md)$/;
const rustBlockedBasenames = new Set(["Cargo.toml", "Cargo.lock", "Trunk.toml", "build.rs"]);
const nodeViteAllowedExtensions = /\.(?:ts|tsx|js|jsx|mjs|cjs|css|scss|html|json|svg|txt|md)$/;
const nodeViteBlockedBasenames = new Set([
  "package.json",
  "yarn.lock",
  "bun.lock",
  "bunfig.toml",
  "pnpm-lock.yaml",
  "package-lock.json",
  "rollup.config.js",
  "rollup.config.ts",
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "tsconfig.json",
  "tsconfig.base.json",
  "tsconfig.build.json",
  "tsconfig.check.json",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
]);

type NativePolicy = {
  readonly kind: "dart" | "maven";
  readonly editableRoots: readonly string[];
};

function validSourcePath(path: string): boolean {
  return (
    !!path &&
    !path.includes("\0") &&
    !path.includes("\\") &&
    !path.split("/").some((part) => !part || part === "." || part === "..")
  );
}

export function sourcePathAllowed(
  policy: EditorSourceSpec | NativePolicy | "t3",
  path: string,
  scope: "base" | "mod" = "mod",
): boolean {
  if (!validSourcePath(path)) return false;
  const parts = path.split("/");
  const name = parts.at(-1)!;
  if (policy === "t3") {
    return (
      t3FilePattern.test(path) &&
      !parts.includes("node_modules") &&
      name !== "package.json" &&
      !t3Migrations.test(path) &&
      !path.startsWith("apps/web/src/branding.logic.")
    );
  }
  const inRoots = policy.editableRoots.some((root) =>
    root.endsWith("/") ? path.startsWith(root) : path === root,
  );
  switch (policy.kind) {
    case "dart":
      return (
        inRoots &&
        !path.includes("..") &&
        name.endsWith(".dart") &&
        !/\.(?:g|freezed|gen)\.dart$/.test(name) &&
        !parts.includes("generated")
      );
    case "maven":
      return (
        inRoots &&
        !path.includes("..") &&
        !parts.includes(".mvn") &&
        name !== "pom.xml" &&
        name !== "build.properties" &&
        name !== ".gitignore"
      );
  }
  if (parts.some((part) => part.startsWith(".") || /^(?:node_modules|target)$/i.test(part)))
    return false;
  // Telegram requires the sponsored surfaces to stay visible, even in a bundled patch.
  if (policy.kind === "npm-vite" && skylineProtectedPaths.test(path)) return false;
  if ("baseOnlyPaths" in policy) {
    const protectedPath = policy.baseOnlyPaths?.find(
      (file) => file.toLowerCase() === path.toLowerCase(),
    );
    if (protectedPath) return scope === "base" && protectedPath === path;
  }
  // The stock checkout has the tests directory, but only the comments mod adds this test.
  if (policy.id === "opendesign" && path.startsWith("apps/web/tests/"))
    return path === "apps/web/tests/ask-claude-bridge.test.ts";
  if (
    policy.id === "presenton" &&
    (path.toLowerCase().startsWith("servers/nextjs/app/api/") ||
      /^route\.[tj]sx?$/.test(name.toLowerCase()))
  )
    return false;
  if (policy.kind === "rust-trunk") {
    return (
      !rustBlockedBasenames.has(name) &&
      rustAllowedExtensions.test(name) &&
      (path.startsWith(policy.webDir + "/") || /^crates\/[\w-]+\/src\//.test(path))
    );
  }
  return (
    inRoots &&
    !parts.some((part) => /^(?:build|dist)$/i.test(part)) &&
    !nodeViteBlockedBasenames.has(name.toLowerCase()) &&
    !/(?:^tsconfig(?:\..*)?\.json$|\.config\.[cm]?[jt]s$)/i.test(name) &&
    (nodeViteAllowedExtensions.test(name) ||
      ("extraExtensions" in policy && !!policy.extraExtensions?.some((ext) => name.endsWith(ext))))
  );
}
