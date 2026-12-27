// oxlint-disable effecttsgo/node-builtin-import -- Exercise real files in an isolated Meetily profile.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { copyMeetilyRecording } from "./MeetilyRecording.ts";

const temp = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "meetily-copy-"));
const wav = Buffer.from("RIFF1234WAVEfmt synthetic audio");

async function fixture(path: string) {
  const root = await NodeFSP.realpath(path);
  const profile = NodePath.join(root, "native-apps", "meetily", "profile");
  const docs = NodePath.join(profile, "Documents");
  const downloads = NodePath.join(root, "Downloads");
  const file = NodePath.join(downloads, "Lantern.WAV");
  await NodeFSP.mkdir(docs, { recursive: true, mode: 0o700 });
  await NodeFSP.mkdir(downloads);
  await NodeFSP.writeFile(file, wav);
  const reveal = vi.fn<(path: string) => void>();
  const pick = vi.fn(async () => file);
  const input = { profile, current: async () => true, pick, reveal };
  return { file, docs, downloads, input, reveal, pick };
}

it("reveals only complete independent copies and never overwrites the original or a prior copy", async () => {
  await using dir = await temp();
  const { input, docs, file, reveal } = await fixture(dir.path);
  for (let i = 0; i < 2; i++) {
    expect(await copyMeetilyRecording(input)).toEqual({ applied: true, cancelled: false });
  }
  expect(reveal).toHaveBeenCalledTimes(2);
  expect(await NodeFSP.readdir(docs)).toHaveLength(2);
  for (const [path] of reveal.mock.calls) {
    expect(NodePath.dirname(path)).toBe(docs);
    expect(NodePath.extname(path)).toBe(".wav");
    expect(await NodeFSP.readFile(path)).toEqual(wav);
    const copy = await NodeFSP.lstat(path);
    expect(copy.mode & 0o777).toBe(0o400);
    expect(copy.nlink).toBe(1);
    expect(copy.ino).not.toBe((await NodeFSP.stat(file)).ino);
    await NodeFSP.unlink(path);
  }
  expect(await NodeFSP.readFile(file)).toEqual(wav);
});

it("does nothing on cancellation or a stale owner before, during or after the picker", async () => {
  await using dir = await temp();
  const { input, docs, pick, reveal } = await fixture(dir.path);
  expect(await copyMeetilyRecording({ ...input, pick: async () => undefined })).toEqual({
    applied: false,
    cancelled: true,
  });
  for (const stop of [1, 2, 3]) {
    let n = 0;
    const reply = await copyMeetilyRecording({ ...input, current: async () => ++n !== stop });
    expect(reply.applied).toBe(false);
    if (stop === 1) expect(pick).not.toHaveBeenCalled();
  }
  expect(reveal).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(docs)).toEqual([]);
  expect(await NodeFSP.readdir(NodePath.dirname(input.profile))).toEqual(["profile"]);
});

it("rejects links, directories, disguised files and oversized sources without leaking paths", async () => {
  await using dir = await temp();
  const { input, docs, file, downloads, reveal } = await fixture(dir.path);
  const link = NodePath.join(downloads, "alias.wav");
  await NodeFSP.symlink(file, link);
  const reject = async (path: string) =>
    expect(await copyMeetilyRecording({ ...input, pick: async () => path })).toEqual({
      applied: false,
      cancelled: false,
    });
  await reject(link);
  await NodeFSP.unlink(link);
  await NodeFSP.link(file, link);
  await reject(file);
  await NodeFSP.unlink(link);
  await NodeFSP.mkdir(link);
  await reject(link);
  await NodeFSP.writeFile(file, "not an audio file");
  await reject(file);
  await NodeFSP.writeFile(file, wav);
  await NodeFSP.truncate(file, 2_000_000_001);
  await reject(file);
  expect(reveal).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(docs)).toEqual([]);
});

it("fails closed on source replacement, reveal failure or a redirected Documents directory", async () => {
  await using dir = await temp();
  const { input, docs, downloads, file, reveal } = await fixture(dir.path);
  let n = 0;
  const current = async () => {
    if (++n === 3) {
      await NodeFSP.unlink(file);
      await NodeFSP.writeFile(file, wav);
    }
    return true;
  };
  expect((await copyMeetilyRecording({ ...input, current })).applied).toBe(false);
  const failReveal = () => {
    throw new Error("Finder unavailable");
  };
  expect((await copyMeetilyRecording({ ...input, reveal: failReveal })).applied).toBe(false);
  await NodeFSP.rmdir(docs);
  await NodeFSP.symlink(downloads, docs);
  expect((await copyMeetilyRecording(input)).applied).toBe(false);
  expect(await NodeFSP.readdir(downloads)).toEqual(["Lantern.WAV"]);
  expect(reveal).not.toHaveBeenCalled();
});

it.each([
  ["M4A", "00000020667479704d344120000000004d34412069736f6d"],
  ["aac", "fff15080021ffc000000000000000000"],
  ["AAC", "fff85080021ffc000000000000000000"],
  ["aac", "41444946000000000000000000000000"],
  ["aac", "49443304000000000000fff15080021ffc"],
] as const)("offers and copies a matching .%s recording (case %#)", async (ext, header) => {
  await using dir = await temp();
  const { input, downloads, reveal } = await fixture(dir.path);
  const path = NodePath.join(downloads, "Voice Memo." + ext);
  const bytes = Buffer.from(header, "hex");
  await NodeFSP.writeFile(path, bytes);
  const pick = async (extensions: string[]) => {
    expect(extensions).toEqual(expect.arrayContaining(["m4a", "aac"]));
    return path;
  };
  expect(await copyMeetilyRecording({ ...input, pick })).toEqual({
    applied: true,
    cancelled: false,
  });
  const copy = reveal.mock.calls[0]![0];
  expect(NodePath.extname(copy)).toBe("." + ext.toLowerCase());
  expect(await NodeFSP.readFile(copy)).toEqual(bytes);
  expect(await NodeFSP.readFile(path)).toEqual(bytes);
  await NodeFSP.writeFile(path, wav);
  expect((await copyMeetilyRecording({ ...input, pick })).applied).toBe(false);
  expect(reveal).toHaveBeenCalledOnce();
});
