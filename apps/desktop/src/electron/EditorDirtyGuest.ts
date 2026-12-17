import { catalogEditor } from "./EditorThemeGuest.ts";

type Editor = {
  execute(command: string, args: object): Promise<unknown>;
  request(method: string, args: object): Promise<unknown>;
};

// Serialized into the offline guest. On each host flush the frame answers whether its
// documents hold unsaved changes. A failed or unreadable answer sends nothing, so the
// host keeps treating the frame as possibly unsaved.
function installDirty(origin: string, id: string) {
  if (window.parent === window) return;
  const channel = "agent-native:dirty";
  const globals = window as unknown as Record<string, Editor | undefined>;
  const any = (list: unknown) =>
    Array.isArray(list) && list.every((item) => typeof item?.dirty === "boolean")
      ? list.some((item: { dirty: boolean }) => item.dirty)
      : undefined;
  const readers: Record<string, (api: Editor) => Promise<unknown>> = {
    deckcraft: async (api) => ((await api.execute("file.info", {})) as { dirty?: unknown }).dirty,
    gridcraft: async (api) => any(await api.request("window.list", {})),
    wordcraft: async (api) =>
      any(((await api.execute("view.switchWindows", {})) as { documents?: unknown }).documents),
  };
  window.addEventListener("message", (event) => {
    const data = event.data as { channel?: unknown; syncId?: unknown } | null;
    if (event.source !== window.parent || event.origin !== origin) return;
    if (data?.channel !== channel || typeof data.syncId !== "number") return;
    const api = globals[id];
    const read = readers[id];
    if (!api || !read) return;
    const syncId = data.syncId;
    read(api).then(
      (dirty) => {
        if (typeof dirty === "boolean")
          window.parent.postMessage({ channel, syncId, dirty }, origin);
      },
      () => {},
    );
  });
}

export function editorDirtyScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const editor = catalogEditor(url, app, origin);
  if (editor?.id !== "wordcraft" && editor?.id !== "deckcraft" && editor?.id !== "gridcraft")
    return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installDirty.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
