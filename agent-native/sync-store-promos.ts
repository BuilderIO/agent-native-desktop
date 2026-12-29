import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Older pins have different recordings. Only use the approved clip and poster together.
const approvedPairs = new Map([
  ["t3", { video: "c170af928b", poster: "ef81d8920e" }],
  ["hyperframes", { video: "02a1500d45", poster: "83018c0d3d" }],
]);
const site = "packages/docs/app/components/store-site";
export const promoSources = [
  "store-content.ts",
  "store-app-clips.ts",
  "store-interface-sources.ts",
  "guides/clips.ts",
  "guides/picture-credits.ts",
  "guides/works.ts",
].map((file) => `/${site}/${file}`);

type Clip = { src: string; poster: string; width: number; height: number; alt: string };

// Use the website's actual selections and attributions at the same pin as the mods.
// Only the selected assets and their metadata go into the renderer.
export async function syncStorePromos(stage: string, git: (...args: string[]) => void) {
  const base = NodeURL.pathToFileURL(NodePath.join(stage, site)).href + "/";
  // The website uses bundler-style relative imports. Resolve them only for these data modules.
  const hook = NodeModule.registerHooks({
    resolve(specifier, context, next) {
      return next(
        context.parentURL?.startsWith(base) &&
          specifier.startsWith(".") &&
          !specifier.endsWith(".ts")
          ? specifier + ".ts"
          : specifier,
        context,
      );
    },
  });
  const promos: Record<string, Clip & { credits: unknown; note?: string }> = {};
  try {
    const { apps }: { apps: { id: string }[] } = await import(base + "store-content.ts");
    const { appClip }: { appClip(app: { id: string }): Clip | undefined } = await import(
      base + "store-app-clips.ts"
    );
    const { slideCredits } = await import(base + "guides/picture-credits.ts");
    for (const app of apps) {
      // Keep the existing screenshots until the replacement recording is approved.
      if (app.id === "photocraft") continue;
      const clip = appClip(app);
      if (!clip) continue;
      const pair = approvedPairs.get(app.id);
      if (pair && !clip.src.endsWith("?v=" + pair.video)) continue;
      if (pair && !clip.poster.endsWith("?v=" + pair.poster)) continue;
      promos[app.id] = { ...clip, ...slideCredits({ src: clip.poster, clip }) };
    }
  } finally {
    hook.deregister();
  }

  const files = new Map<string, string>();
  for (const { src, poster } of Object.values(promos)) {
    for (const url of [src, poster]) {
      const match =
        /^\/store-preview\/(?:[\w-]+\/)*[\w.-]+\.(?:mp4|webp|png|jpg)\?v=([a-f0-9]{10})$/.exec(url);
      if (!match) throw new Error(`Unversioned Store promo: ${url}`);
      files.set(url.split("?")[0]!, match[1]!);
    }
  }
  git(
    "sparse-checkout",
    "add",
    ...Array.from(files.keys(), (path) => "/packages/docs/public" + path),
  );
  for (const [path, version] of files) {
    const bytes = NodeFS.readFileSync(NodePath.join(stage, "packages/docs/public", path));
    if (!NodeCrypto.hash("sha256", bytes).startsWith(version))
      throw new Error(`Stale Store promo: ${path}`);
  }
  NodeFS.writeFileSync(NodePath.join(stage, "store-promos.json"), JSON.stringify(promos));
}
