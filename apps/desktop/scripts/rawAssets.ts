import type { Rolldown } from "vite-plus/pack";

// vp pack uses Rolldown directly, without Vite's ?raw loader.
export const rawAssets: Rolldown.Plugin = {
  name: "t3code:raw-assets",
  async load(id) {
    if (!id.endsWith("?raw")) return null;
    const file = id.slice(0, -4);
    this.addWatchFile(file);
    const text = await this.fs.readFile(file, { encoding: "utf8" });
    // Branding rewrites product names in bundled JS. A patch is data, and changing
    // even a comment breaks the exact match with its reviewed Store package.
    if (file.endsWith(".patch")) {
      const bytes = Buffer.from(text).toString("base64");
      return {
        code: `export default Buffer.from("${bytes}", "base64").toString("utf8");`,
        moduleType: "js",
      };
    }
    return { code: text, moduleType: "text" };
  },
};
