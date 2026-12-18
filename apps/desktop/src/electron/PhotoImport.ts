import { editorDownloads } from "@agent-native/shell/artcraftCatalog";
// Compatibility path for the stock archive only. Source editions own their file inbox.
// Only arm a new import frame. Never send synthetic drops to an existing editor.
function importPhoto(origin: string) {
  if (window === window.parent || "agentNative" in window) return;
  function receive(event: MessageEvent) {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.channel !== "photocraft:import"
    )
      return;
    const file = event.data.file;
    if (!(file instanceof File) || file.type !== "image/png" || file.size > 24000000) return;
    window.removeEventListener("message", receive);
    function deliver() {
      const canvas = document.getElementById("photocraft_canvas");
      if (!canvas || document.getElementById("photocraft_loading")) return;
      observer.disconnect();
      const transfer = new DataTransfer();
      transfer.items.add(file);
      for (const type of ["dragenter", "dragover", "drop"]) {
        canvas.dispatchEvent(
          new DragEvent(type, {
            dataTransfer: transfer,
            bubbles: true,
            cancelable: true,
            clientX: canvas.clientWidth / 2,
            clientY: canvas.clientHeight / 2,
          }),
        );
      }
    }
    const observer = new MutationObserver(deliver);
    observer.observe(document.body, { childList: true, subtree: true });
    deliver();
  }
  window.addEventListener("message", receive);
}
export function photoImportScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
) {
  if (
    url.host !== "photocraft.artcraft.invalid" ||
    url.pathname !== "/" ||
    url.search !== "?photoCopy" ||
    app.version !== "0.24.6" ||
    (app.sha256 !== "70021a1f6c209a2aed6f408faa65baafe6c84981c2ad9200513ebeefaa9348d8" &&
      (!editorDownloads.photocraft || app.sha256 !== editorDownloads.photocraft.sha256))
  )
    return "";
  return `<script>(${importPhoto.toString()})(${JSON.stringify(origin)});</script>`;
}
