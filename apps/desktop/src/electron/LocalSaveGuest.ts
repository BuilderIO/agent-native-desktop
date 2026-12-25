interface PickerOptions {
  suggestedName?: string;
  types?: { accept?: Record<string, string | string[]> }[];
}

// Runs before feature detection. The only signal from Desktop is a download result, never
// a path or a grant. A subsequent save always needs a new choice, even on the same handle.
export function installLocalSave(defaultExtension = "") {
  const pending = new Map<string, (name: string | null) => void>();
  const cancelled = () => new DOMException("Save cancelled", "AbortError");

  function handle(file: File, extension = defaultExtension) {
    return {
      kind: "file",
      get name() {
        return file.name;
      },
      getFile: async () => file,
      isSameEntry: async () => false,
      async createWritable() {
        let data = new Blob();
        let cursor = 0;
        function resize(size: number) {
          return size <= data.size
            ? data.slice(0, size)
            : new Blob([data, new Uint8Array(size - data.size)]);
        }
        const stream = new WritableStream<FileSystemWriteChunkType>({
          write(chunk) {
            if (typeof chunk === "object" && "type" in chunk && !(chunk instanceof Blob)) {
              if (chunk.type === "seek" && chunk.position != null) {
                cursor = chunk.position;
                return;
              }
              if (chunk.type === "truncate" && chunk.size != null) {
                data = resize(chunk.size);
                cursor = Math.min(cursor, chunk.size);
                return;
              }
              if (chunk.type !== "write" || chunk.data == null) {
                throw new TypeError("Invalid write");
              }
              cursor = chunk.position ?? cursor;
              chunk = chunk.data;
            }
            const part = new Blob([chunk]);
            data = new Blob([resize(cursor), part, data.slice(cursor + part.size)]);
            cursor += part.size;
          },
          async close() {
            const link = document.createElement("a");
            link.download =
              extension && !file.name.toLowerCase().endsWith(extension)
                ? file.name + extension
                : file.name;
            link.href = URL.createObjectURL(data);
            try {
              const name = await new Promise<string | null>((resolve) => {
                pending.set(link.href, resolve);
                link.click();
              });
              if (name === null) {
                throw new DOMException("Could not save the file", "NotAllowedError");
              }
              if (!name) throw cancelled();
              file = new File([data], name);
            } finally {
              pending.delete(link.href);
              URL.revokeObjectURL(link.href);
            }
          },
        });
        function write(chunk: FileSystemWriteChunkType) {
          const writer = stream.getWriter();
          const result = writer.write(chunk);
          writer.releaseLock();
          return result;
        }
        return Object.assign(stream, {
          write,
          truncate: (size: number) => write({ type: "truncate", size }),
          seek: (position: number) => write({ type: "seek", position }),
        });
      },
    };
  }

  // browser-fs-access checks for the open picker when choosing *both* implementations.
  Object.assign(window, {
    showSaveFilePicker: async ({ suggestedName, types = [] }: PickerOptions = {}) => {
      const name = suggestedName || "download";
      const extensions = types
        .flatMap((type) => Object.values(type.accept ?? {}).flat())
        .filter((ext) => /^\.[a-z0-9]+$/i.test(ext))
        .map((ext) => ext.toLowerCase());
      const extension =
        extensions.find((ext) => name.toLowerCase().endsWith(ext)) ?? extensions[0];
      return handle(new File([], name), extension);
    },
    showOpenFilePicker: ({ multiple = false } = {}) =>
      new Promise((resolve, reject) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = multiple;
        input.oncancel = () => reject(cancelled());
        input.onchange = () => resolve(Array.from(input.files ?? [], (file) => handle(file)));
        input.click();
      }),
  });
  return (url: string, name: string | null) => pending.get(url)?.(name);
}
