import { loadRepoEnv, relayBundleGuard } from "../../../scripts/lib/public-config.ts";

interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

/**
 * Dev mode outputs ESM for HMR, which leaves `import.meta.env` in the bundle, and Hermes cannot
 * parse it. Release builds strip it on their own.
 */
export default function stripImportMetaEnv(context: { readonly mode: string }) {
  const env = loadRepoEnv();
  return {
    ...relayBundleGuard(),
    name: "t3-strip-import-meta-env",
    options(options: BuildOptions) {
      return {
        ...options,
        transform: {
          ...options.transform,
          define: {
            ...options.transform?.define,
            ...(context.mode === "development" ? { "import.meta.env": "undefined" } : {}),
            "process.env.T3CODE_RELAY_URL": JSON.stringify(env.T3CODE_RELAY_URL ?? ""),
            "process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY": JSON.stringify(
              env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "",
            ),
          },
        },
      };
    },
  };
}
