// oxlint-disable effecttsgo/node-builtin-import -- Share per-app use with an-mod without rewriting install manifests.
// oxlint-disable effecttsgo/global-date -- The CLI reads ISO timestamps from Electron.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export function createAppUsage(root: string, now = Date.now) {
  const dir = NodePath.join(root, "usage");
  const file = (id: string) => NodePath.join(dir, id + ".json");
  const valid = /^[a-z0-9][a-z0-9-]{0,99}$/;
  return {
    async opened(id: string) {
      if (!valid.test(id)) return;
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await NodeFSP.lstat(dir)).isDirectory()) return;
      const temp = file(id) + "." + NodeCrypto.randomUUID();
      await NodeFSP.writeFile(
        temp,
        JSON.stringify({ lastOpenedAt: new Date(now()).toISOString() }),
        {
          flag: "wx",
          mode: 0o600,
        },
      );
      await NodeFSP.rename(temp, file(id));
    },
    async recent(id: string) {
      if (!valid.test(id)) return false;
      try {
        if (!(await NodeFSP.lstat(dir)).isDirectory()) return false;
        const info = await NodeFSP.lstat(file(id));
        if (!info.isFile() || info.size > 1024) return false;
        const { lastOpenedAt } = JSON.parse(await NodeFSP.readFile(file(id), "utf8"));
        if (typeof lastOpenedAt !== "string") return false;
        const age = now() - Date.parse(lastOpenedAt);
        return age >= 0 && age <= 30 * 86_400_000;
      } catch {
        return false;
      }
    },
  };
}
