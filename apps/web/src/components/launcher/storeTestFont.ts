import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline";
import { onTestFinished } from "vite-plus/test";

// Use the launcher's actual metrics even when dependencies live outside the dev server root.
export async function loadStoreFont() {
  const face = new FontFace("Inter Variable", `url(${inter})`, { weight: "100 900" });
  document.fonts.add(face);
  onTestFinished(() => {
    document.fonts.delete(face);
  });
  await face.load();
  await document.fonts.ready;
}
