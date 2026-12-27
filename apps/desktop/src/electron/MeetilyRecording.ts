// oxlint-disable effecttsgo/node-builtin-import -- Local, bounded file transfer from a native open panel.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const maxBytes = 2_000_000_000;

const isoMedia = (b: Buffer) => b.toString("latin1", 4, 8) === "ftyp";

const media = {
  wav: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE",
  mp3: (b) => b.toString("latin1", 0, 3) === "ID3" || (b.readUInt16BE() & 0xffe0) === 0xffe0,
  flac: (b) => b.toString("latin1", 0, 4) === "fLaC",
  ogg: (b) => b.toString("latin1", 0, 4) === "OggS",
  mp4: isoMedia,
  m4a: isoMedia,
  // Raw AAC can start with an ADTS frame (with or without CRC), ADIF or an ID3 tag.
  aac: (b) =>
    (b.readUInt16BE() & 0xfff6) === 0xfff0 ||
    b.toString("latin1", 0, 4) === "ADIF" ||
    b.toString("latin1", 0, 3) === "ID3",
  mkv: (b) => b.readUInt32BE() === 0x1a45dfa3,
  webm: (b) => b.readUInt32BE() === 0x1a45dfa3,
  wma: (b) => b.toString("hex", 0, 16) === "3026b2758e66cf11a6d900aa0062ce6c",
} satisfies Record<string, (header: Buffer) => boolean>;

function unchanged(before: NodeFS.Stats, after: NodeFS.Stats) {
  return (
    after.isFile() &&
    after.nlink === 1 &&
    after.dev === before.dev &&
    after.ino === before.ino &&
    after.size === before.size &&
    after.mtimeMs === before.mtimeMs &&
    after.ctimeMs === before.ctimeMs
  );
}

async function privateFolder(path: string) {
  const info = await NodeFSP.lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0 ||
    (await NodeFSP.realpath(path)) !== path
  ) {
    throw new Error("Invalid recording folder.");
  }
  return info;
}

export async function copyMeetilyRecording(input: {
  profile: string;
  current: () => Promise<boolean>;
  pick: (extensions: string[]) => Promise<string | undefined>;
  reveal: (path: string) => void;
}) {
  // Never accept a path from a renderer or send filenames or filesystem errors back to it.
  const failed = { applied: false, cancelled: false };
  try {
    if (!(await input.current())) return failed;
    const selected = await input.pick(Object.keys(media));
    if (selected === undefined) return { applied: false, cancelled: true };
    if (!(await input.current()) || !NodePath.isAbsolute(selected)) return failed;
    const ext = NodePath.extname(selected).slice(1).toLowerCase();
    if (!Object.hasOwn(media, ext) || (await NodeFSP.realpath(selected)) !== selected)
      return failed;
    const info = await NodeFSP.lstat(selected);
    if (!info.isFile() || info.nlink !== 1 || info.size < 16 || info.size > maxBytes) return failed;
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
    await using source = await NodeFSP.open(selected, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    if (!unchanged(info, await source.stat())) return failed;
    const header = Buffer.alloc(16);
    if (
      (await source.read(header, 0, header.length, 0)).bytesRead !== header.length ||
      !media[ext as keyof typeof media](header)
    ) {
      return failed;
    }

    // Resolve the launcher's own root (e.g. /tmp on macOS), never links in the guest tree.
    const root = await NodeFSP.realpath(NodePath.resolve(input.profile, "../../.."));
    const base = NodePath.join(root, "native-apps", "meetily");
    const profile = NodePath.join(base, "profile");
    if ((await NodeFSP.realpath(input.profile)) !== profile) return failed;
    const documents = NodePath.join(profile, "Documents");
    await privateFolder(base);
    await privateFolder(profile);
    const folder = await privateFolder(documents);
    const { bavail, bsize } = await NodeFSP.statfs(documents);
    if (bavail * bsize < 2 * info.size + 256_000_000) return failed;

    // Stage outside the guest's writable home. A hard link publishes a complete, independent
    // copy exclusively, never a link to the selected original. Disposal removes the staging name.
    await using stage = await NodeFSP.mkdtempDisposable(NodePath.join(base, ".recording-"));
    const temp = NodePath.join(stage.path, "copy");
    await using output = await NodeFSP.open(temp, "wx", 0o600);
    const buffer = Buffer.alloc(1024 * 1024);
    for (let pos = 0; pos < info.size;) {
      const length = Math.min(buffer.length, info.size - pos);
      const { bytesRead } = await source.read(buffer, 0, length, pos);
      if (!bytesRead) return failed;
      await output.writeFile(buffer.subarray(0, bytesRead));
      pos += bytesRead;
    }
    await output.chmod(0o400);
    const copy = await output.stat();
    if (
      copy.size !== info.size ||
      !(await input.current()) ||
      !unchanged(info, await source.stat()) ||
      !unchanged(info, await NodeFSP.lstat(selected)) ||
      (await NodeFSP.realpath(selected)) !== selected
    ) {
      return failed;
    }
    const now = await privateFolder(documents);
    if (folder.ino !== now.ino || folder.dev !== now.dev) return failed;
    const dest = NodePath.join(documents, `Recording-${NodeCrypto.randomUUID()}.${ext}`);
    await NodeFSP.link(temp, dest);
    try {
      const published = await NodeFSP.lstat(dest);
      if (
        !published.isFile() ||
        published.nlink !== 2 ||
        published.ino !== copy.ino ||
        published.dev !== copy.dev ||
        (await NodeFSP.realpath(dest)) !== dest
      ) {
        return failed;
      }
      input.reveal(dest);
    } catch {
      const linked = await NodeFSP.lstat(dest);
      if (
        linked.dev === copy.dev &&
        linked.ino === copy.ino &&
        (await NodeFSP.realpath(dest)) === dest
      ) {
        await NodeFSP.unlink(dest);
      }
      return failed;
    }
    return { applied: true, cancelled: false };
  } catch {
    return failed;
  }
}
