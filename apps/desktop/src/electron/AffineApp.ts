import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { createIsolatedEditorTab } from "./IsolatedEditorTab.ts";
import { affineExport, affineOrigin, affineRequest, serveAffine } from "./AffineSource.ts";

export function createAffine(
  root: string,
  activeDist: () => Promise<EditorActiveDist | undefined>,
) {
  return createIsolatedEditorTab({
    id: "affine",
    name: "AFFiNE",
    root,
    origin: affineOrigin,
    activeDist,
    navigate(input) {
      const url = URL.parse(input);
      return (
        !!url &&
        url.protocol === "https:" &&
        !url.pathname.includes(".") &&
        affineRequest(url, "GET")
      );
    },
    request: affineRequest,
    download(event, item) {
      if (!affineExport(item.getURL(), item.getFilename())) event.preventDefault();
    },
    serve: serveAffine,
  });
}
