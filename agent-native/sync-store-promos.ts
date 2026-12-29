import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Older pins have different recordings. Only use the approved clip and poster together.
const approvedPairs = new Map([
  ["photocraft", { video: "2115f59591", poster: "82dce65525" }],
  ["t3", { video: "c170af928b", poster: "ef81d8920e" }],
  ["hyperframes", { video: "02a1500d45", poster: "83018c0d3d" }],
]);

type Slide = { clip?: { src: string; poster: string } };

// Only the opening clip and its poster ship in the installer.
export function syncStorePromos(stage: string, git: (...args: string[]) => void) {
  const galleries: Record<string, Slide[]> = JSON.parse(
    NodeFS.readFileSync(
      NodePath.join(stage, "packages/mods/desktop/store/app-gallery.json"),
      "utf8",
    ),
  );
  const files = new Map<string, string>();
  for (const [id, slides] of Object.entries(galleries)) {
    const clip = slides[0]?.clip;
    if (!clip) continue;
    const { src, poster } = clip;
    const pair = approvedPairs.get(id);
    if (pair && (!src.endsWith("?v=" + pair.video) || !poster.endsWith("?v=" + pair.poster)))
      continue;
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
}
