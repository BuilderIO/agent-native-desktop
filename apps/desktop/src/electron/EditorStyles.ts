// oxlint-disable effecttsgo/node-builtin-import -- Editor drafts require bounded no-follow reads and atomic replacement.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const maxCss = 64 * 1024;
// A draft can exceed the preview limit. Hash its bytes without parsing or applying them.
const maxRecovery = 16 * 1024 * 1024;
type Saved = { version: string; enabled: boolean; css: string };

function validate(css: string) {
  // CSS escapes can spell function names. Some image functions accept bare strings as URLs.
  if (
    Buffer.byteLength(css) > maxCss ||
    /(?![\t\r\n])\p{Cc}|\\|@import|@font-face|(?:url|src|image-set|image|expression|paint)\s*\(|<\/?style\b/iu.test(
      css,
    )
  )
    throw new Error("Use local CSS only, without imports, URLs or escapes (64 KiB maximum).");
  const rules = css.replace(/\/\*[\s\S]*?\*\/|"[^"\r\n]*"|'[^'\r\n]*'/g, "");
  let depth = 0;
  for (const char of rules) {
    if (char === "{") depth++;
    if (char === "}" && --depth < 0) break;
  }
  if (depth || !rules.includes("{") || /\/\*|["']/.test(rules))
    throw new Error("Write complete CSS rules in mod.css before previewing.");
  return css;
}

async function folder(path: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory())
    throw new Error("Expected a local styles folder.");
}

async function inspect(path: string) {
  const info = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return undefined;
  if (!info.isFile() || info.nlink !== 1)
    throw new Error("Expected a regular, unlinked style file.");
  return info;
}

async function read(path: string, limit: number, mode: "text" | "digest" = "text") {
  const info = await inspect(path);
  if (!info) return;
  if (info.size > limit) throw new Error("Style file exceeds the size limit.");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  await using file = await NodeFSP.open(path, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  const current = await file.stat();
  if (
    !current.isFile() ||
    current.nlink !== 1 ||
    current.ino !== info.ino ||
    current.dev !== info.dev ||
    current.size !== info.size
  )
    throw new Error("Style file changed while opening.");
  if (mode === "digest") {
    let bytes = 0;
    const hash = NodeCrypto.createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false, end: info.size })) {
      hash.update(chunk);
      bytes += chunk.length;
    }
    if (bytes !== info.size) throw new Error("Style file changed while reading.");
    return hash.digest("hex");
  }
  const data = Buffer.alloc(info.size + 1);
  const { bytesRead } = await file.read(data);
  if (bytesRead !== info.size) throw new Error("Style file changed while reading.");
  return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead));
}

async function replace(path: string, text: string) {
  const temp = NodePath.join(NodePath.dirname(path), NodeCrypto.randomUUID() + ".tmp");
  try {
    await NodeFSP.writeFile(temp, text, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, path);
  } finally {
    await NodeFSP.rm(temp, { force: true });
  }
}

async function approved(path: string): Promise<Saved | undefined> {
  const text = await read(path, maxCss * 3);
  if (text === undefined) return;
  const saved = JSON.parse(text) as Partial<Saved> | null;
  if (
    typeof saved?.version !== "string" ||
    typeof saved.enabled !== "boolean" ||
    typeof saved.css !== "string"
  )
    throw new Error("Invalid saved editor style.");
  return { version: saved.version, enabled: saved.enabled, css: validate(saved.css) };
}

export function createEditorStyles(root: string) {
  const previews = new Map<string, { version: string; hash: string }>();
  let tail = Promise.resolve();
  function run<T>(id: string, version: string, work: (dir: string, state: string) => Promise<T>) {
    const result = tail.then(async () => {
      if (
        typeof id !== "string" ||
        !/^[a-z0-9-]+$/.test(id) ||
        !version.trim() ||
        version.length > 256
      )
        throw new Error("Invalid editor or release.");
      if (previews.get(id)?.version !== version) previews.delete(id);
      await folder(root);
      return work(NodePath.join(root, id), NodePath.join(root, id + ".json"));
    });
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function draft(dir: string) {
    await folder(dir);
    return validate((await read(NodePath.join(dir, "mod.css"), maxCss)) ?? "");
  }

  return {
    remove(id: string) {
      return run(id, "remove", async (dir, state) => {
        previews.delete(id);
        await NodeFSP.rm(dir, { recursive: true, force: true });
        await NodeFSP.rm(state, { force: true });
      });
    },
    workspace(id: string, version: string) {
      return run(id, version, async (dir, state) => {
        await folder(dir);
        const path = NodePath.join(dir, "mod.css");
        if ((await inspect(path)) === undefined)
          await replace(path, (await approved(state))?.css ?? "");
        const instructions = [
          "# " + id + " editor styles",
          "Edit only mod.css in this folder. The launcher previews it inside the local editor.",
          "This build draws its interface and document together on a WebAssembly canvas.",
          "Use the canvas selector for whole-surface effects such as a color filter or outline.",
          ...(id === "photocraft"
            ? [
                "PhotoCraft sets outline: none inline. Keep an outline inside its full-window canvas. Example:",
                "canvas { outline: 6px solid #ed427b !important; outline-offset: -6px; }",
              ]
            : []),
          "CSS cannot change individual tools, buttons, text or objects drawn inside the canvas.",
          "Explain that limitation if asked for such a change. Do not invent toolbar selectors.",
          "Preserve unrelated rules. Prefer stable selectors, clear contrast and visible focus.",
          "Use plain CSS under 64 KiB. Avoid imports, URLs, escapes and external resources.",
          "Leave installed files alone. The user reviews and saves the preview in the launcher.",
          "",
        ].join("\n");
        for (const name of ["AGENTS.md", "CLAUDE.md"])
          await replace(NodePath.join(dir, name), instructions);
        return dir;
      });
    },

    preview(id: string, version: string) {
      return run(id, version, async (dir) => {
        previews.delete(id);
        const css = await draft(dir);
        previews.set(id, { version, hash: NodeCrypto.hash("sha256", css) });
        return css;
      });
    },

    save(id: string, version: string, reviewedCss: string) {
      return run(id, version, async (dir, state) => {
        const candidate = previews.get(id);
        if (!candidate) throw new Error("Preview the draft before saving.");
        const css = await draft(dir);
        if (css !== reviewedCss || NodeCrypto.hash("sha256", css) !== candidate.hash)
          throw new Error("The draft changed. Preview again before saving.");
        await replace(state, JSON.stringify({ version, css, enabled: true }));
        previews.delete(id);
      });
    },

    draftDigest(id: string, version: string) {
      return run(id, version, async (dir) => {
        await folder(dir);
        const digest = await read(NodePath.join(dir, "mod.css"), maxRecovery, "digest");
        if (digest === undefined) throw new Error("No style draft.");
        return digest;
      });
    },

    discard(id: string, version: string, reviewedCss?: string, reviewedDigest?: string) {
      return run(id, version, async (dir, state) => {
        await folder(dir);
        const path = NodePath.join(dir, "mod.css");
        const restored = (await approved(state))?.css ?? "";
        if (reviewedDigest !== undefined) {
          const current = await read(path, maxRecovery, "digest");
          if (current !== reviewedDigest)
            throw new Error("The draft changed. Review it again before discarding.");
        }
        if (reviewedCss !== undefined && (await read(path, maxCss)) !== reviewedCss)
          throw new Error("The draft changed. Review it again before discarding.");
        await replace(path, restored);
        previews.delete(id);
      });
    },

    status(id: string, version: string) {
      return run(id, version, async (dir, state) => {
        const saved = await approved(state);
        const needsReview = !!saved && saved.version !== version;
        const enabled = saved !== undefined && saved.enabled && !needsReview;
        // A draft may be invalid or over the preview limit. Only inspect its presence here.
        const styleDraft =
          !saved &&
          !!(await NodeFSP.lstat(dir).catch(() => null))?.isDirectory() &&
          !!(await inspect(NodePath.join(dir, "mod.css")))?.size;
        return {
          css: enabled ? saved.css : "",
          enabled,
          needsReview,
          saved: !!saved,
          ...(styleDraft && { styleDraft }),
        };
      });
    },

    enable(id: string, version: string, enabled: boolean) {
      return run(id, version, async (_, state) => {
        const saved = await approved(state);
        if (!saved || (enabled && saved.version !== version))
          throw new Error("Preview and save a style for this release first.");
        await replace(state, JSON.stringify({ ...saved, enabled }));
        previews.delete(id);
      });
    },
  };
}
