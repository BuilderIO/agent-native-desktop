import { catalogEditor, catalogEntry } from "./EditorThemeGuest.ts";

// Serialized into the offline guest. EffectCraft's web edition asks for a project's name with
// window.prompt, which Electron never shows and answers with null, so Save looked cancelled.
// Suggest a name nothing in the app's own storage has yet, so saving replaces no other project
// there. The macOS or Windows save dialog that follows lets the person rename the file.
function installSaveName() {
  if (window.parent === window) return;
  window.prompt = (message, name) => {
    if (message !== "Save project as:" || !name) return null;
    const dot = name.lastIndexOf(".");
    const stem = name
      .slice(name.lastIndexOf("/") + 1, dot)
      .replace(/ \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d(?= copy$|$)/, "");
    // oxlint-disable-next-line effecttsgo/global-date -- The name shows the person's wall-clock time.
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, "0");
    const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
    const time = [two(now.getHours()), two(now.getMinutes()), two(now.getSeconds())].join(".");
    return `${stem} ${date} ${time}${name.slice(dot)}`;
  };
}

// Chromium refuses its file picker inside a frame from another origin, so Open did nothing. Without
// the picker these editors use an ordinary file field, which works there.
function removeOpenPicker() {
  if (window.parent !== window) Reflect.deleteProperty(window, "showOpenFilePicker");
}

// Replaces the browser dialogs an editor relies on where the desktop app can't show them.
export function editorDialogsScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  // Desktop can reopen a cached build after an update. The cross-origin picker restriction
  // applies to every build, even when the frame has no agent or theme controls.
  const id = catalogEntry(url, origin)?.id;
  if (id === "filmcraft" || id === "solidcraft")
    return `<script>(${removeOpenPicker.toString()})();</script>`;
  return catalogEditor(url, app, origin)?.id === "effectcraft"
    ? `<script>(${installSaveName.toString()})();</script>`
    : "";
}
