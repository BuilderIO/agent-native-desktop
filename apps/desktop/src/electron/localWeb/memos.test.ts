import { expect, it } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import { memoParts } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/memosMods.ts";
import { memos } from "./memos.ts";

const context = {
  socket: "/tmp/anw-x/s",
  profile: "/profile",
  runtime: "/runtime",
  secret: "secret",
};

it("pins one official release per architecture by archive and by binary", () => {
  for (const arch of ["arm64", "x64"] as const) {
    const release = memos.release[arch]!;
    expect(release.url).toBe(
      `https://github.com/usememos/memos/releases/download/26.11.3/memos_26.11.3_darwin_${arch === "x64" ? "amd64" : "arm64"}.tar.gz`,
    );
    expect(release.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release.entrySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release.bytes).toBeGreaterThan(1_000_000);
    expect(release.extract).toEqual([release.entry]);
  }
});

it("serves only over a private socket and keeps notes and settings inside the profile", () => {
  const args = memos.run.args(context);
  expect(args[args.indexOf("--unix-sock") + 1]).toBe(context.socket);
  expect(args[args.indexOf("--data") + 1]).toBe("/profile/data");
  expect(args[args.indexOf("--driver") + 1]).toBe("sqlite");
  expect(args[args.indexOf("--config-dir") + 1]).toBe("/profile/config");
  expect(args[args.indexOf("--config-apply") + 1]).toBe("off");
  // No TCP address, port, external URL or database server is ever configured.
  for (const flag of ["--addr", "--port", "--dsn", "--instance-url"])
    expect(args).not.toContain(flag);
  expect(memos.run.folders).toEqual(["data", "config"]);
  expect(memos.run.ready).toBe("/healthz");
  expect(memos.run.env).toBeUndefined();
});

it("registers only a manifest id the launcher knows, with prompt editing closed", () => {
  expect(isLocalWebId(memos.id)).toBe(true);
  expect(isLocalWebEditable(memos.id)).toBe(false);
});

it("carries only open tasks, even when nested below a completed item", () => {
  expect(
    memoParts("text\n- [X] done\n  * [ ] keep\n1. [ ] next\n~~~md\n- [ ] example\n~~~", true),
  ).toEqual(["* [ ] keep\n1. [ ] next"]);
  expect(memoParts("- [x] done", true)).toEqual([]);
  expect(memoParts("- [ ] plan\n    - [ ] draft\n      1. [ ] review\n- [ ] ship", true)).toEqual([
    "- [ ] plan\n    - [ ] draft\n        1. [ ] review\n- [ ] ship",
  ]);
});

it("keeps fenced examples intact across heading levels", () => {
  const example = "# Build\n````sh\n# Test\n```\n## More\n````";
  expect(memoParts("intro\n" + example + "\n\n### Deploy\n~~~\n# example\n~~~", false)).toEqual([
    example,
    "### Deploy\n~~~\n# example\n~~~",
  ]);
  expect(memoParts("#tag\nbody", false)).toEqual([]);
});
