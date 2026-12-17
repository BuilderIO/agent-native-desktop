import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

for (const browser of ["brave", "zen"])
  NodeTest.test(browser + " native message round trip", (t) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "research ' test "));
    t.after(() => NodeFS.rmSync(dir, { force: true, recursive: true }));
    const cli = NodePath.join(dir, "test CLI");
    NodeFS.writeFileSync(
      cli,
      '#!/bin/sh\n[ "$1" = "-p" ] && [ "$2" = "--tools" ] && [ "$3" = "" ] || exit 1\ncat\n',
      { mode: 0o700 },
    );
    NodeChildProcess.execFileSync(process.execPath, ["install.ts", browser, dir, cli], {
      cwd: import.meta.dirname,
    });
    const manifest = NodePath.join(dir, "com.agent_native.research.json");
    const { path, allowed_origins, allowed_extensions } = JSON.parse(
      NodeFS.readFileSync(manifest, "utf8"),
    );
    function ask(kind, text, valid = true) {
      const body = Buffer.from(JSON.stringify({ version: 1, kind, text }));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      const reply = NodeChildProcess.execFileSync(
        path,
        valid ? (allowed_origins ?? [manifest, ...allowed_extensions]) : ["unknown"],
        { input: Buffer.concat([header, body]) },
      );
      NodeAssert.equal(reply.readUInt32LE(), reply.length - 4);
      return JSON.parse(reply.subarray(4));
    }
    NodeAssert.equal(ask("status", "").ok, true);
    NodeAssert.equal(ask("status", "page").ok, false);
    NodeAssert.equal(ask("selection", "private", false).ok, false);
    NodeAssert.equal(ask("selection", "x".repeat(8001)).ok, false);
    NodeAssert.equal(ask("organize", '[{"key":"a","title":"t","url":"private"}]').ok, false);
    for (const [kind, text] of [
      ["selection", "--help 🐦"],
      ["summary", "Notes"],
      ["organize", '[{"key":"x","title":"Birds"}]'],
    ])
      NodeAssert.deepEqual(ask(kind, text), { ok: true, text });
    NodeFS.writeFileSync(cli, '#!/bin/sh\necho "Not logged in - private details" >&2\nexit 1\n');
    const failure = ask("selection", "test");
    NodeAssert.equal(failure.ok, false);
    NodeAssert.match(failure.error, /signed-in session/);
    NodeAssert.doesNotMatch(failure.error, /private details/);
  });
