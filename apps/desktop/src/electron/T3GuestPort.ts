// oxlint-disable effecttsgo/node-builtin-import -- This function also runs in the generated standalone bootstrap.
import type * as NodeFSP from "node:fs/promises";
import type * as NodeNet from "node:net";
import type * as NodePath from "node:path";

// The browser catalog and cached threads belong to the exact loopback origin.
// Serialize this same policy into the standalone web shell.
export async function guestPort(
  root: string,
  fs: typeof NodeFSP,
  net: typeof NodeNet,
  path: typeof NodePath,
) {
  const file = path.join(root, "server-port.json");
  const valid = (port: number) => Number.isInteger(port) && port > 1024 && port < 65536;
  async function preferred() {
    try {
      const port = JSON.parse(await fs.readFile(file, "utf8")).port;
      if (valid(port)) return { port: Number(port), recorded: true };
    } catch {
      // Older shells picked a fresh port on each launch.
    }
    const dir = path.join(root, "electron", "IndexedDB");
    let newest = 0;
    let port = 0;
    for (const name of await fs.readdir(dir).catch(() => [])) {
      const candidate = Number(/^http_127\.0\.0\.1_(\d+)\.indexeddb\.leveldb$/.exec(name)?.[1]);
      if (!valid(candidate)) continue;
      const stat = await fs.lstat(path.join(dir, name)).catch(() => undefined);
      if (stat?.isDirectory() && stat.mtimeMs > newest) {
        newest = stat.mtimeMs;
        port = candidate;
      }
    }
    return { port, recorded: false };
  }
  function listen(port: number) {
    return new Promise<number>((resolve, reject) => {
      const socket = net.createServer();
      socket.once("error", reject);
      socket.listen(port, "127.0.0.1", () => {
        const address = socket.address();
        socket.close(() => {
          if (address && typeof address !== "string") resolve(address.port);
          else reject(new Error("No local T3 port available."));
        });
      });
    });
  }
  const { port: wanted, recorded } = await preferred();
  const port = wanted ? await listen(wanted).catch(() => listen(0)) : await listen(0);
  if (!recorded) {
    const temp = await fs.mkdtemp(path.join(root, ".port-"));
    try {
      const staged = path.join(temp, "server-port.json");
      await fs.writeFile(staged, JSON.stringify({ port: wanted || port }), { mode: 0o600 });
      await fs.rename(staged, file);
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  return port;
}
