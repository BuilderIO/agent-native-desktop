#!/usr/bin/env node

import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import type { DESKTOP_WORKSPACES } from "@agent-native/shell/appProfile";
import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import { desktopSourcePackages } from "@agent-native/shell/sourcePackages";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { build } from "vite-plus";

class StoreCatalogError extends Schema.TaggedError<
  StoreCatalogError,
  { readonly brand: unique symbol }
>()("StoreCatalogError", {
  message: Schema.String,
}) {}

type WorkspaceApp = (typeof DESKTOP_WORKSPACES)[number]["apps"][number];
type CatalogApp = ArtcraftApp | WorkspaceApp;
type ModCopy = { id: string; name: string; summary: string };
type PackagedMod = {
  app: string;
  id: string;
  title: string;
  summary: string;
  icon: string;
  screenshots: string[];
  promoTile?: string;
  video?: string;
};

interface StoreRegistries {
  editors: readonly ArtcraftApp[];
  desktopAppIsListed: (app: ArtcraftApp) => boolean;
  workspaces: typeof DESKTOP_WORKSPACES;
  firstPartyStoreApps: ReadonlyMap<string, string>;
  storeCollections: (
    apps: readonly ArtcraftApp[],
    workspace: readonly WorkspaceApp[],
  ) => { id: string; title: string; items: CatalogApp[] }[];
  modLink: (id: string) => string | undefined;
  storeDestination: (request: { tab: "mods"; mod: string }) => { modId?: string };
  nativeExternalDiscoveryMods: (id: string) => readonly ModCopy[];
  nativeExternalListing: (
    id: string,
  ) => { version: string; website: string; mods: readonly ModCopy[] } | undefined;
  localWebModListings: readonly (ModCopy & { appId: string; promoId: string })[];
  starterMods: readonly {
    id: string;
    title: string;
    tagline: string;
    appCatalogId: string;
  }[];
  picks: readonly { id: string; name: string; appId: string; search: string }[];
  packaged: ReadonlyMap<string, PackagedMod>;
  openAppIcons: ReadonlyMap<string, string>;
  artcraftIcons: Readonly<Record<string, string>>;
  workspaceAppArtwork: (id: string) => string | undefined;
  galleryImages: (id: string) => readonly string[] | undefined;
  featureImage: (id: string) => string | undefined;
  modDescription: (id: string) => string | undefined;
  modSummary: (id: string) => string | undefined;
  modImages: (id: string) => readonly string[];
  modIcon: (id: string) => string | undefined;
  descriptionFor: (id: string) => string | undefined;
  initializeGT: (config: { defaultLocale: string }) => Promise<void>;
  m: (message: string) => string;
}

const repoRoot = Effect.flatMap(Path.Path, (path) =>
  path.fromFileUrl(new URL("../../../", import.meta.url)),
);

const readStoreRegistries = Effect.fn("StoreCatalog.readRegistries")(function* (root: string) {
  const path = yield* Path.Path;
  const web = path.join(root, "apps/web");
  const launcher = path.join(web, "src/components/launcher").replaceAll("\\", "/");
  const gtI18n = (yield* path.fromFileUrl(new URL(import.meta.resolve("gt-i18n")))).replaceAll(
    "\\",
    "/",
  );
  const entry = "\0store-catalog";
  const gtStub = "\0store-catalog-gt-react";
  return yield* Effect.tryPromise({
    try: async () => {
      const bundle = await build({
        configFile: false,
        envFile: false,
        root: web,
        logLevel: "silent",
        resolve: { tsconfigPaths: true, alias: { "~": path.join(web, "src") } },
        ssr: { noExternal: true },
        // Evaluate the Store with the capabilities of a fully supported Desktop install.
        define: { "globalThis.launcherPackages": "({ source: true, immichSupported: true })" },
        plugins: [
          {
            name: "store-catalog",
            enforce: "pre",
            resolveId: (id) =>
              id === "store-catalog" ? entry : id === "gt-react" ? gtStub : undefined,
            load(id) {
              if (id === gtStub) {
                return `
                  import {
                    initializeGT as initGt,
                    mSource as rawMSource,
                    msg,
                    part,
                    plural,
                    select,
                  } from ${JSON.stringify(gtI18n)};
                  let gtInitPromise;
                  const ensureGt = (config = { defaultLocale: "en" }) =>
                    (gtInitPromise ??= Promise.resolve(initGt(config)));
                  export const mSource = (...args) => {
                    void ensureGt();
                    return rawMSource(...args);
                  };
                  export { msg, part, plural, select };
                  export const getMessages = async () => mSource;
                  export const onLocaleChange = () => () => {};
                  export const getLocale = () => "en";
                  export const setLocale = async () => {};
                  export const initializeGT = (config) => ensureGt(config);
                  export const useGT = () => mSource;
                  export const useMessages = () => mSource;
                  export const useLocale = () => "en";
                  export const GTProvider = ({ children }) => children;
                  export const T = ({ children }) => children;
                  export const Var = ({ children }) => children;
                  export const Select = ({ children }) => children;
                  export const n = (value) => String(value);
                  export const ordinal = (value) => String(value);
                `;
              }
              if (id === entry) {
                return `
                  import { canGet, canImportEditor, canLaunch, opensWebsite } from "~/components/launcher/library.ts";
                  export { initializeGT } from "gt-react";
                  export { modLink, storeDestination } from "~/components/launcher/storeLinks.ts";
                  export { localWebModListings } from "~/components/launcher/developerToolsCatalog.ts";
                  export { editors } from "~/components/launcher/library.ts";
                  export { picks } from "~/components/launcher/storeModPromos.ts";
                  export { nativeExternalListing, nativeExternalDiscoveryMods } from "~/components/launcher/nativeExternalClient.ts";
                  export { descriptionFor } from "~/components/launcher/storeDescriptions.ts";
                  export { firstPartyStoreApps } from "@t3tools/shared/storeLink";
                  export { storeCollections } from "~/components/launcher/storeCollections.ts";
                  export { galleryImages } from "~/components/launcher/StoreGallery.tsx";
                  export { featureImage } from "~/components/launcher/StoreArt.tsx";
                  export { modDescription, modSummary, modImages, modIcon, packaged } from "~/components/launcher/ModArtwork.tsx";
                  export { openAppIcons } from "~/components/launcher/openAppIcons.tsx";
                  export { artcraftIcons } from "~/components/launcher/icons/index.ts";
                  export { STARTER_MODS as starterMods } from "~/components/onboarding/starterCatalog";
                  export { m } from "~/i18n/messages";
                  export { DESKTOP_WORKSPACES as workspaces } from "@agent-native/shell/appProfile";
                  export { workspaceAppArtwork } from "@agent-native/shell";
                  export const desktopAppIsListed = (app) => canLaunch(app) &&
                    (canGet(app) || canImportEditor(app) || opensWebsite(app));
                `;
              }
              const filename = id.replace(/\?url$/, "");
              if (/\.(?:png|svg|webp|jpe?g|mp4)$/.test(filename)) {
                return (
                  "export default " +
                  JSON.stringify(path.relative(root, filename).replaceAll("\\", "/"))
                );
              }
              if (id.endsWith(".css")) return "export default {}";
            },
            transform(code, id) {
              // Expose the renderer's private registries to this build only.
              switch (id) {
                case launcher + "/storeModPromos.ts":
                  return code + "\nexport { picks };";
                case launcher + "/openAppIcons.tsx":
                  return code + "\nexport { artwork as openAppIcons };";
                case launcher + "/ModArtwork.tsx":
                  return code + "\nexport { packaged };";
                case path.join(root, "agent-native/shell/AppIcon.tsx").replaceAll("\\", "/"):
                  return code.replaceAll(
                    "import.meta.url",
                    JSON.stringify(
                      new URL("../../../agent-native/shell/AppIcon.tsx", import.meta.url).href,
                    ),
                  );
              }
            },
          },
        ],
        build: {
          ssr: true,
          target: "node24",
          write: false,
          rolldownOptions: {
            input: "store-catalog",
            treeshake: { moduleSideEffects: false },
            // The registry runs from a data URL, which createRequire(import.meta.url) cannot use.
            output: { codeSplitting: false, polyfillRequire: false },
          },
        },
      });
      const outputs = Array.isArray(bundle) ? bundle : [bundle];
      const chunk = outputs
        .flatMap((item) => ("output" in item ? item.output : []))
        .find((item) => item.type === "chunk");
      if (!chunk || chunk.type !== "chunk") throw new Error("Store registry bundle is empty");
      const registries = (await import(
        "data:text/javascript," + encodeURIComponent(chunk.code)
      )) as StoreRegistries;
      await registries.initializeGT({ defaultLocale: "en" });
      return registries;
    },
    catch: (cause) =>
      new StoreCatalogError({ message: `Could not load Desktop Store registries. ${cause}` }),
  });
});

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const appId = (app: CatalogApp) => ("appId" in app ? (app.catalogId ?? app.appId) : app.id);

// The English Store descriptions are the source for product comparisons.
function commercialAlternatives(description: string | undefined) {
  const match = description?.match(
    /\balternative to (.+?)(?= (?:for|where|built|powered|with|that)\b|[.!?]|,? and the |$)/,
  );
  return (
    match?.[1]
      ?.split(/,\s*(?:and )?| and /)
      .map((name) => name.trim())
      .sort() ?? []
  );
}

const makeStoreCatalog = Effect.fn("StoreCatalog.make")(function* () {
  const root = yield* repoRoot;
  const path = yield* Path.Path;
  const data = yield* readStoreRegistries(root);
  const workspaceApps = data.workspaces.flatMap(({ apps }) => apps);
  const catalogApps = [...data.editors, ...workspaceApps];
  const appIds = new Set(catalogApps.map(appId));
  const sourceById = new Map<string, (typeof editorSourceSpecs)[number]>(
    editorSourceSpecs.map((spec) => [spec.id, spec]),
  );
  const missingSources = [...sourceById.keys()].filter((id) => !appIds.has(id)).sort();
  if (missingSources.length > 0) {
    return yield* new StoreCatalogError({
      message: `Missing apps for editor sources: ${missingSources.join(", ")}`,
    });
  }
  const categories = data
    .storeCollections(data.editors, workspaceApps)
    .map(({ id, title, items }) => ({ id, name: title, appIds: items.map(appId).sort() }))
    .sort(byId);
  const categoryByApp = new Map(
    categories.flatMap(({ id, appIds }) => appIds.map((app) => [app, id] as const)),
  );
  if (categoryByApp.size !== catalogApps.length) {
    return yield* new StoreCatalogError({
      message: "Every Desktop Store app must have a unique ID and a category.",
    });
  }
  const entries = yield* Effect.forEach(catalogApps, (app) =>
    Effect.gen(function* () {
      const id = appId(app);
      const native = data.nativeExternalListing(id);
      const editor = sourceById.get(id);
      const workspace = "appId" in app;
      const icon =
        data.artcraftIcons[id] ?? data.workspaceAppArtwork(id) ?? data.openAppIcons.get(id);
      const description = data.descriptionFor(id);
      const iconPath = icon?.startsWith("file:")
        ? path.relative(root, yield* path.fromFileUrl(new URL(icon))).replaceAll("\\", "/")
        : icon;
      return {
        id,
        name: workspace ? app.displayName : app.name,
        categoryId: categoryByApp.get(id)!,
        category: workspace ? undefined : app.category,
        summary: workspace ? app.description : app.summary,
        description,
        storeListed: workspace
          ? data.firstPartyStoreApps.has(id)
          : id !== "t3" && data.desktopAppIsListed(app),
        website: workspace
          ? new URL(app.startPath, app.origin).href
          : native?.website || app.url || undefined,
        source: workspace ? undefined : app.source || undefined,
        version: native?.version ?? editor?.version ?? (workspace ? undefined : app.web?.version),
        commercialAlternatives: commercialAlternatives(
          description ?? (workspace ? app.description : app.summary),
        ),
        icon: iconPath?.startsWith("data:") ? undefined : iconPath,
        screenshots: data.galleryImages(id) ?? [],
        promo: data.featureImage(id),
      };
    }),
  );
  const apps = entries.sort(byId);

  const modCopy = new Map<string, ModCopy & { appId: string }>();
  for (const [id, mod] of data.packaged) {
    modCopy.set(id, { id, appId: mod.app, name: mod.title, summary: mod.summary });
  }
  for (const app of apps) {
    if (!app.storeListed) continue;
    for (const mod of data.nativeExternalDiscoveryMods(app.id)) {
      const id = `${app.id}-${mod.id}`;
      modCopy.set(id, { ...mod, id, appId: app.id });
    }
  }
  for (const { promoId: id, appId, name, summary } of data.localWebModListings) {
    if (apps.some((app) => app.id === appId && app.storeListed)) {
      modCopy.set(id, { id, appId, name, summary });
    }
  }
  for (const mod of data.starterMods) {
    if (apps.some((app) => app.id === mod.appCatalogId && app.storeListed)) {
      modCopy.set(mod.id, {
        id: mod.id,
        appId: mod.appCatalogId,
        name: mod.title,
        summary: mod.tagline,
      });
    }
  }
  const picks = new Map(data.picks.map((pick) => [pick.id, pick]));
  for (const pick of picks.values()) {
    modCopy.set(pick.id, { summary: modCopy.get(pick.id)?.summary ?? "", ...pick });
  }
  const missingModApps = [...modCopy.values()]
    .filter((mod) => !appIds.has(mod.appId))
    .map((mod) => mod.id)
    .sort();
  if (missingModApps.length > 0) {
    return yield* new StoreCatalogError({
      message: `Missing apps for mods: ${missingModApps.join(", ")}`,
    });
  }
  const mods = [...modCopy.values()]
    .map(({ id, appId, name, summary }) => {
      const manifest = data.packaged.get(id);
      const assets = manifest && packageAssets(manifest);
      const images = data.modImages(id);
      const pick = picks.get(id);
      // Packaged IDs can differ from published slugs. Only advertise a direct
      // handoff when the renderer can resolve the public URL back to a mod.
      const link = data.modLink(id);
      const publicSlug = (link && new URL(link).searchParams.get("mod")) || id;
      const direct = data.storeDestination({ tab: "mods", mod: publicSlug }).modId;
      return {
        id,
        appId,
        publicSlug,
        publicAppSlug: data.firstPartyStoreApps.get(appId) ?? appId,
        directLink: !!direct,
        name: data.m(name),
        summary: data.modSummary(id) || data.m(summary) || undefined,
        description: data.modDescription(id),
        icon: assets?.icon ?? data.modIcon(id),
        screenshots: assets?.screenshots ?? images,
        video: assets?.video,
        promo: assets?.promo ?? (pick ? images[0] : undefined),
        featured: pick && { image: images[0], search: pick.search },
      };
    })
    .sort(byId);
  const missingPackages = desktopSourcePackages
    .map(({ manifest }) => manifest.id)
    .filter((id) => !modCopy.has(id))
    .sort();
  const missingPromos = mods
    .filter((mod) => mod.featured && !mod.featured.image)
    .map((mod) => mod.id);
  if (missingPackages.length || missingPromos.length) {
    return yield* new StoreCatalogError({
      message: [
        missingPackages.length && `Missing source mods: ${missingPackages.join(", ")}`,
        missingPromos.length && `Missing promo artwork for mods: ${missingPromos.join(", ")}`,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }

  const assets = [
    ...new Set(
      [
        ...[...apps, ...mods].flatMap(({ icon, screenshots, promo }) => [
          icon,
          ...screenshots,
          promo,
        ]),
        ...mods.flatMap((mod) => [mod.featured?.image, mod.video]),
      ].filter((asset) => asset !== undefined),
    ),
  ].sort();
  yield* validateAssets(root, assets);

  return {
    schemaVersion: 1,
    apps,
    categories,
    mods,
    counts: {
      apps: apps.length,
      listedApps: apps.filter((app) => app.storeListed).length,
      categories: categories.length,
      mods: mods.length,
      appsWithCommercialAlternatives: apps.filter((app) => app.commercialAlternatives.length)
        .length,
      assets: assets.length,
    },
  };
});

function packageAssets(mod: PackagedMod) {
  const path = (filename: string) => `agent-native/upstream/mods/${mod.app}/${mod.id}/${filename}`;
  return {
    icon: path(mod.icon),
    screenshots: mod.screenshots.map(path),
    video: mod.video ? path(mod.video) : undefined,
    promo: mod.promoTile ? path(mod.promoTile) : undefined,
  };
}

export const validateAssets = Effect.fn("StoreCatalog.validateAssets")(function* (
  root: string,
  assets: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const broken = yield* Effect.filter(
    assets,
    (asset) => {
      if (
        !asset ||
        path.isAbsolute(asset) ||
        asset.includes("\\") ||
        asset.split("/").includes("..")
      )
        return Effect.succeed(true);
      return fs.stat(path.join(root, asset)).pipe(
        Effect.map((stat) => stat.type !== "File"),
        Effect.orElseSucceed(() => true),
      );
    },
    { concurrency: 16 },
  );
  if (broken.length) {
    return yield* new StoreCatalogError({
      message: `Broken Store asset paths:\n${broken.join("\n")}`,
    });
  }
});

const snapshotIds = Schema.fromJsonString(
  Schema.Struct({
    apps: Schema.Array(Schema.Struct({ id: Schema.String })),
    categories: Schema.Array(Schema.Struct({ id: Schema.String })),
    mods: Schema.Array(Schema.Struct({ id: Schema.String })),
  }),
);

type SnapshotIds = typeof snapshotIds.Type;
const formatCatalog = (catalog: Effect.Success<ReturnType<typeof makeStoreCatalog>>) =>
  JSON.stringify(catalog, null, 2) + "\n";

function describeDrift(snapshot: string, catalog: SnapshotIds) {
  const existing = Schema.decodeOption(snapshotIds)(snapshot);
  if (Option.isNone(existing)) return "\nThe file does not contain a valid Store catalog.";
  const missing = (["apps", "categories", "mods"] as const).flatMap((key) => {
    const oldIds = new Set(existing.value[key].map(({ id }) => id));
    const ids = catalog[key].filter(({ id }) => !oldIds.has(id)).map(({ id }) => id);
    return ids.length ? [`Missing ${key}: ${ids.join(", ")}`] : [];
  });
  return missing.length ? "\n" + missing.join("\n") : "";
}

export const checkStoreCatalog = Effect.fn("StoreCatalog.check")(function* (
  file: string,
  expected: string,
  catalog: SnapshotIds,
) {
  const fs = yield* FileSystem.FileSystem;
  const existing = yield* fs.readFileString(file);
  if (existing !== expected) {
    return yield* new StoreCatalogError({
      message: `Store catalog drift in ${file}.${describeDrift(existing, catalog)}\nRegenerate with --out ${file}.`,
    });
  }
});

const command = Command.make(
  "export-store-catalog",
  { out: Flag.String("out").pipe(Flag.optional), check: Flag.String("check").pipe(Flag.optional) },
  ({ out, check }) =>
    Effect.gen(function* () {
      if (Option.isSome(out) && Option.isSome(check)) {
        return yield* new StoreCatalogError({ message: "Use either --out or --check." });
      }
      const fs = yield* FileSystem.FileSystem;
      const catalog = yield* makeStoreCatalog();
      const json = formatCatalog(catalog);
      if (Option.isSome(check)) {
        yield* checkStoreCatalog(check.value, json, catalog);
      } else if (Option.isSome(out)) {
        yield* fs.writeFileString(out.value, json);
      } else {
        yield* Console.log(json.slice(0, -1));
      }
    }),
).pipe(
  Command.withDescription("Export the Desktop Store catalog or check a generated copy for drift."),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.tapError((error) => Console.error(error.message)),
    Effect.tapDefect((defect) =>
      Console.error(defect instanceof Error ? (defect.stack ?? defect.message) : String(defect)),
    ),
    NodeRuntime.runMain({ disableErrorReporting: true }),
  );
}
