import { BUILDER_PROVIDER_INSTANCE_ID } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import type { ModelManifestData } from "./ModelManifest.ts";

/** Gateway IDs stay intact; only known catalog classifications cross the adapter boundary. */
export function applyBuilderModelCatalog(
  provider: ServerProvider,
  manifest: ModelManifestData,
): ServerProvider {
  if (provider.instanceId !== BUILDER_PROVIDER_INSTANCE_ID || provider.driver !== "pi") {
    return provider;
  }
  const entries = Object.values(manifest.providers ?? {}).flatMap((catalog) => catalog.models);
  return {
    ...provider,
    models: provider.models.map((model) => {
      if (model.isCustom || !model.slug.startsWith("builder/")) return model;
      const id = model.slug.slice("builder/".length);
      const canonical = entries.filter((entry) => entry.slug === id);
      const matches = canonical.length
        ? canonical
        : entries.filter((entry) =>
            entry.aliases?.some((alias) => alias.toLowerCase() === id.toLowerCase()),
          );
      const statuses = new Set(matches.map((entry) => entry.status));
      // Unknown or conflicting catalogs cannot authorize hiding a discovered model.
      if (statuses.size !== 1) return model;
      const { isLegacy: _previous, ...rest } = model;
      return statuses.has("legacy") ? { ...rest, isLegacy: true } : rest;
    }),
  };
}
