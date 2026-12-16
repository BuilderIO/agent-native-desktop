import { describe, expect, it } from "vite-plus/test";
import { buildCustomCommitMessage, parseInstalledModsFromGitLog } from "./modTrailers.ts";

describe("modTrailers", () => {
  it("extracts Mod trailers from git log output", () => {
    const log = [
      [
        "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
        "2026-11-30T20:00:00Z",
        "custom(mail-2): Add 3-Lane Triage Board",
        "Mod: mail-triage-lanes@1.0.0\n",
      ].join("\u001f"),
      [
        "1111111222222233333334444444555555566666",
        "2026-11-29T18:00:00Z",
        "custom(mail-2): Tweak spacing",
        "Manual tweak without mod trailer\n",
      ].join("\u001f"),
    ].join("\u001e");

    expect(parseInstalledModsFromGitLog(log)).toEqual([
      {
        id: "mail-triage-lanes@1.0.0",
        commitSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
        subject: "custom(mail-2): Add 3-Lane Triage Board",
        appliedAt: "2026-11-30T20:00:00Z",
      },
    ]);
  });

  it("omits mods whose commit was reverted later on the branch", () => {
    const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const log = [
      [
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "2026-11-30T21:00:00Z",
        'Revert "custom(mail-2): Add 3-Lane Triage Board"',
        `This reverts commit ${sha}.\n`,
      ].join("\u001f"),
      [
        sha,
        "2026-11-30T20:00:00Z",
        "custom(mail-2): Add 3-Lane Triage Board",
        "Mod: mail-triage-lanes@1.0.0\n",
      ].join("\u001f"),
    ].join("\u001e");

    expect(parseInstalledModsFromGitLog(log)).toEqual([]);
  });

  it("formats commit messages with optional Mod trailer", () => {
    expect(buildCustomCommitMessage("mail-2", "Add lanes")).toBe("custom(mail-2): Add lanes");
    expect(buildCustomCommitMessage("mail-2", "Add lanes", "mail-triage-lanes@1.0.0")).toBe(
      "custom(mail-2): Add lanes\n\nMod: mail-triage-lanes@1.0.0",
    );
  });

  describe("Restored-To", () => {
    const sha = (c: string) => c.repeat(40);
    const entry = (id: string, subject: string, body: string) =>
      [sha(id), "2026-12-01T00:00:00Z", subject, body].join("\u001f");
    const mod = (id: string, name: string) =>
      entry(id, `custom(mail-2): ${name}`, `Mod: ${name}\n`);
    const restore = (id: string, to: string) =>
      entry(id, "custom(mail-2): Restored: earlier", `Restored-To: ${to}\n`);
    const ids = (...records: string[]) =>
      parseInstalledModsFromGitLog(records.join("\u001e")).map((item) => item.id);

    it("lists the mods as of the restored commit", () => {
      expect(ids(restore("c", sha("a")), mod("b", "two"), mod("a", "one"))).toEqual(["one"]);
    });

    it("restores forward over an earlier restore", () => {
      // a(one) b(two) r1(->a) c(three) r2(->b): back to b's mods.
      expect(
        ids(
          restore("e", sha("b")),
          mod("d", "three"),
          restore("c", sha("a")),
          mod("b", "two"),
          mod("a", "one"),
        ),
      ).toEqual(["two", "one"]);
      // r3(->c) returns to the state right after r1.
      expect(
        ids(
          restore("f", sha("d")),
          restore("e", sha("b")),
          mod("d", "three"),
          restore("c", sha("a")),
          mod("b", "two"),
          mod("a", "one"),
        ),
      ).toEqual(["three", "one"]);
    });

    it("lists no mods after a restore to Original", () => {
      expect(ids(mod("c", "later"), restore("b", "original"), mod("a", "one"))).toEqual(["later"]);
    });

    it("ignores a target a rebase rewrote", () => {
      expect(ids(restore("c", sha("9")), mod("b", "two"), mod("a", "one"))).toEqual(["two", "one"]);
    });
  });
});
