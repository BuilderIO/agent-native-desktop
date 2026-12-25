import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

// Serialized into the offline guest. A newer LightCraft rewrites the library in a format older ones
// can't read. Its first storage call comes before it reads anything, so that call waits here until
// the library files are copied. Photos are never rewritten, so they need no copy. Without a verified
// copy the library stays closed and unchanged.
function installLibraryCopy(version: string) {
  const storage = navigator.storage;
  if (!storage?.getDirectory) return;
  const open = storage.getDirectory.bind(storage);
  const marker = "agent-native-library.json";
  // The catalog snapshot goes last: a copy that has it is complete.
  const names = [
    "presets.json",
    "view.json",
    "prefs.json",
    "ui.json",
    "catalog.log",
    "catalog.snap",
  ];
  const found = <T>(entry: Promise<T>) =>
    entry.catch((error: unknown) => {
      if ((error as { name?: unknown } | null)?.name === "NotFoundError") return undefined;
      throw error;
    });
  const read = async (folder: FileSystemDirectoryHandle, name: string) => {
    const file = await found(folder.getFileHandle(name));
    return file && new Uint8Array(await (await file.getFile()).arrayBuffer());
  };
  const write = async (folder: FileSystemDirectoryHandle, name: string, bytes: Uint8Array) => {
    const file = await folder.getFileHandle(name, { create: true });
    const stream = await file.createWritable();
    await stream.write(bytes as Uint8Array<ArrayBuffer>);
    await stream.close();
    const saved = await read(folder, name);
    if (saved?.length !== bytes.length || saved.some((byte, index) => byte !== bytes[index]))
      throw new Error(`${name} was not copied completely`);
  };
  const text = (bytes: Uint8Array | undefined) => bytes && new TextDecoder().decode(bytes).trim();

  async function keep(root: FileSystemDirectoryHandle) {
    const active = text(await read(root, "active-library")) ?? "";
    const from = /^library-[A-Za-z0-9-]{1,64}$/.test(active) ? active : "library";
    let seen: { version?: unknown; from?: unknown } | null | undefined;
    try {
      seen = JSON.parse(text(await read(root, marker)) || "{}");
    } catch {
      // An unreadable marker says nothing about the copy, so make another one.
    }
    if (seen?.version === version && seen?.from === from) return;
    const library = await found(root.getDirectoryHandle(from));
    const files: [string, Uint8Array][] = [];
    for (const name of library ? names : []) {
      const bytes = await read(library!, name);
      if (bytes) files.push([name, bytes]);
    }
    let copy: string | undefined;
    if (files.some(([name]) => name.startsWith("catalog."))) {
      // LightCraft accepts this name in "active-library", which is how a copy is put back.
      // oxlint-disable-next-line effecttsgo/global-date -- Serialized into the guest, which has no Effect clock.
      copy = `library-before-${version.replaceAll(/[^A-Za-z0-9]/g, "-")}-${Date.now()}`;
      try {
        const folder = await root.getDirectoryHandle(copy, { create: true });
        for (const [name, bytes] of files) await write(folder, name, bytes);
      } catch (error) {
        await root.removeEntry(copy, { recursive: true }).catch(() => {});
        throw error;
      }
    }
    await write(root, marker, new TextEncoder().encode(JSON.stringify({ version, from, copy })));
  }

  let ready: Promise<void> | undefined;
  storage.getDirectory = async () => {
    const root = await open();
    ready ??= keep(root);
    try {
      await ready;
    } catch (error) {
      // oxlint-disable-next-line effecttsgo/global-console -- The guest page has no other log.
      console.error("LightCraft library copy failed:", error);
      const status = document.getElementById("lightcraft_loading");
      if (status) {
        status.style.padding = "32px";
        status.style.textAlign = "center";
        status.textContent =
          "LightCraft was updated, but it couldn’t save a backup of your library first, so your library wasn’t opened. Your photos and edits are unchanged. Free up some disk space, then reopen LightCraft.";
      }
      await new Promise(() => {});
    }
    return root;
  };
}

/** Copies LightCraft's library before a version it was not opened with yet can rewrite it. */
export function editorLibraryScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const release = artcraftCatalog.find((item) => item.id === "lightcraft")?.web;
  if (
    url.host !== "lightcraft.artcraft.invalid" ||
    release?.version !== app.version ||
    release.sha256 !== app.sha256 ||
    url.protocol !== new URL(origin).protocol ||
    (url.pathname !== "/" && url.pathname !== "/index.html")
  )
    return "";
  return `<script>(${installLibraryCopy.toString()})(${JSON.stringify(app.version)});</script>`;
}

/** LightCraft 0.23 rewrites the library in a format that earlier versions can't open. */
export function libraryRestoreBlocked(id: string, from: string, to: string): string | undefined {
  const older = (version: string) => {
    const [major = 0, minor = 0] = version.split(".").map(Number);
    return major === 0 && minor < 23;
  };
  return id === "lightcraft" && older(to) && !older(from)
    ? `LightCraft ${to} can’t open your photo library anymore, because version ${from} updated it.`
    : undefined;
}
