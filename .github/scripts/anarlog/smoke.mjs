import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

import { ANARLOG_NATIVE_MANIFEST as manifest } from "../../../agent-native/upstream/packages/mods/desktop/AnarlogSupport.ts";

// A window can open even if macOS refused the SQLite extension. Check a fresh
// library from the actual archive, using the Store's sandbox and private home.
const root = NodeFS.mkdtempSync(
  NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "anarlog-smoke-"),
);
try {
  NodeChildProcess.execFileSync("/usr/bin/ditto", ["-x", "-k", process.argv[2], root]);
  const app = NodePath.join(root, manifest.bundleName);
  NodeChildProcess.execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", app]);
  const profile = NodePath.join(root, "profile");
  await manifest.syncProfile(profile, new Set(), { enabledMods: [] });
  const { args, env, sandboxProfile } = manifest.buildLaunch(profile, {});
  const binary = NodePath.join(app, "Contents/MacOS", manifest.executableName);
  const child = NodeChildProcess.spawn(
    "/usr/bin/sandbox-exec",
    ["-p", sandboxProfile, binary, ...args],
    {
      env,
      stdio: "ignore",
    },
  );
  const stopped = NodeEvents.once(child, "exit");
  try {
    const db = NodePath.join(profile, "library.sqlite");
    const query = `SELECT count(*), count(*) FILTER (WHERE name IN ('sessions','session_documents'))
                   FROM sqlite_schema WHERE type = 'table'`;
    const deadline = Date.now() + 60000;
    let tables = 0;
    while (true) {
      if (await Promise.race([stopped, NodeTimersPromises.setTimeout(500)])) {
        throw new Error("Anarlog exited before its meeting library was ready");
      }
      if (NodeFS.existsSync(db)) {
        // The database can appear before SQLite finishes opening its WAL.
        const result = NodeChildProcess.spawnSync("/usr/bin/sqlite3", ["-readonly", db, query], {
          encoding: "utf8",
        });
        if (result.error) throw result.error;
        const [total, required] = result.stdout.trim().split("|").map(Number);
        tables = total;
        if (result.status === 0 && total >= 81 && required === 2) break;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Incomplete Anarlog meeting library (${tables} tables)`);
      }
    }
    // After repeated load failures the app can fall back to local-only tables.
    // Require the library to be mapped by this process, even in that case.
    const library = NodePath.join(app, "Contents/Frameworks/cloudsync.dylib");
    const loaded = NodeChildProcess.spawnSync("/usr/sbin/lsof", [
      "-nP",
      "-a",
      "-p",
      String(child.pid),
      "-d",
      "txt",
      library,
    ]);
    if (loaded.status !== 0) throw new Error("Anarlog did not load cloudsync.dylib");
    console.log(
      `Anarlog loaded cloudsync.dylib and created ${tables} tables including sessions and session_documents`,
    );
  } finally {
    if (child.kill()) {
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      await stopped;
      clearTimeout(timeout);
    }
  }
} finally {
  NodeFS.rmSync(root, { recursive: true, force: true });
}
