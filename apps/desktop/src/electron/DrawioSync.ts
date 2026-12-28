// oxlint-disable effecttsgo/node-builtin-import -- Starts draw.io from Electron main with a private debugging pipe.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";

// draw.io shows a chat's edit of its open file only after the person clicks to synchronize. This
// runs inside its page and takes that step for them when the window has no unsaved work, as one
// undo step. Serialized with toString, so it must not use anything outside its own body.
export function drawioSyncPage(): boolean {
  type File = {
    data: string;
    stat?: { mtimeMs: number };
    unwatchedSaves?: boolean;
    savingFile?: boolean;
    inConflictState?: boolean;
    isModified: () => boolean;
    setModified: (value: boolean) => void;
    setShadowPages: (pages: unknown) => void;
    getShadowPages: () => unknown;
    getLatestVersion: (done: (latest: File) => void, failed: () => void) => void;
  };
  type Ui = {
    dialog?: unknown;
    editor: { graph: { isEditing: () => boolean }; setStatus: (status: string) => void };
    getCurrentFile: () => unknown;
    replaceFileData: (data: string) => void;
    updateDocumentTitle: () => void;
  };
  type Stat = { mtimeMs: number };
  type Change = (this: Ui, curr: Stat, prev: Stat, file: File) => void;
  const page = globalThis as unknown as {
    agentNativeSync?: boolean;
    EditorUi?: { prototype: { handleFileChange?: Change } };
    mxUtils: {
      parseXml: (xml: string) => {
        documentElement: {
          nodeName: string;
          getAttribute: (name: string) => string | null;
          getElementsByTagName: (name: string) => ArrayLike<unknown>;
        };
      };
    };
  };
  const proto = page.EditorUi?.prototype;
  const ask = proto?.handleFileChange;
  // The app is still loading.
  if (!proto || !ask) return false;
  if (page.agentNativeSync) return true;
  page.agentNativeSync = true;
  const idle = (ui: Ui, file: File) =>
    ui.getCurrentFile() === file &&
    !file.isModified() &&
    !file.savingFile &&
    !file.inConflictState &&
    !ui.editor.graph.isEditing() &&
    !ui.dialog;
  // The chat gives each of its edits a new agentNativeEdit value on the <mxfile> root.
  const markOf = (xml: string) => {
    const root = page.mxUtils.parseXml(xml).documentElement;
    return root.nodeName === "mxfile" && root.getElementsByTagName("diagram").length
      ? root.getAttribute("agentNativeEdit")
      : null;
  };
  proto.handleFileChange = function (curr, prev, file) {
    const usual = () => ask.call(this, curr, prev, file);
    const outside =
      curr.mtimeMs !== 0 &&
      curr.mtimeMs !== prev.mtimeMs &&
      !file.unwatchedSaves &&
      file.stat?.mtimeMs !== curr.mtimeMs;
    if (!outside || !idle(this, file)) return usual();
    file.getLatestVersion((latest) => {
      try {
        const mark = markOf(latest.data);
        // Only a new chat edit, and only while the window is still idle.
        if (!mark || mark === markOf(file.data) || !idle(this, file)) return usual();
        this.replaceFileData(latest.data);
        file.data = latest.data;
        if (latest.stat) file.stat = latest.stat;
        file.setShadowPages(latest.getShadowPages());
        file.setModified(false);
        this.updateDocumentTitle();
        this.editor.setStatus("");
      } catch {
        usual();
      }
    }, usual);
  };
  return true;
}

type Pipe = {
  write: number;
  read: number;
  buffered: Buffer;
  id: number;
  // Windows that already have the sync.
  done: Set<string>;
};
type Reply = { id?: number; result?: Record<string, any> };

async function call(pipe: Pipe, method: string, params: object, sessionId?: string) {
  const id = ++pipe.id;
  NodeFS.writeSync(pipe.write, JSON.stringify({ id, method, params, sessionId }) + "\0");
  const chunk = Buffer.alloc(65_536);
  for (let tries = 0; tries < 100; tries++) {
    for (let end = pipe.buffered.indexOf(0); end >= 0; end = pipe.buffered.indexOf(0)) {
      const reply = JSON.parse(pipe.buffered.subarray(0, end).toString("utf8")) as Reply;
      pipe.buffered = pipe.buffered.subarray(end + 1);
      if (reply.id === id) return reply.result ?? {};
    }
    try {
      const size = NodeFS.readSync(pipe.read, chunk, 0, chunk.length, null);
      pipe.buffered = Buffer.concat([pipe.buffered, chunk.subarray(0, size)]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
      await NodeTimersPromises.setTimeout(100);
    }
  }
  throw new Error("draw.io did not answer.");
}

async function install(pipe: Pipe) {
  const expression = "(" + drawioSyncPage.toString() + ")()";
  const { targetInfos = [] } = await call(pipe, "Target.getTargets", {});
  for (const { type, targetId } of targetInfos as { type: string; targetId: string }[]) {
    if (type !== "page" || pipe.done.has(targetId)) continue;
    const { sessionId } = await call(pipe, "Target.attachToTarget", { targetId, flatten: true });
    const { result } = await call(
      pipe,
      "Runtime.evaluate",
      { expression, returnByValue: true },
      sessionId,
    );
    // False while the window is still loading, so the next pass tries again.
    if (result?.value === true) pipe.done.add(targetId);
    await call(pipe, "Target.detachFromTarget", { sessionId });
  }
}

// Both ends of each channel go to draw.io itself, so it never sees them close. With a plain pipe,
// Agent-Native quitting would make draw.io quit too.
async function openChannels() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "an-drawio-"));
  try {
    const paths = [NodePath.join(dir, "in"), NodePath.join(dir, "out")] as const;
    await NodeUtil.promisify(NodeChildProcess.execFile)("/usr/bin/mkfifo", ["-m", "600", ...paths]);
    const child = paths.map((path) => NodeFS.openSync(path, "r+")) as [number, number];
    const { O_NONBLOCK, O_RDONLY, O_WRONLY } = NodeFS.constants;
    const write = NodeFS.openSync(paths[0], O_WRONLY | O_NONBLOCK);
    const read = NodeFS.openSync(paths[1], O_RDONLY | O_NONBLOCK);
    return {
      child,
      pipe: { write, read, buffered: Buffer.alloc(0), id: 0, done: new Set<string>() },
    };
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

// Starts draw.io with the sync, and adds it to windows opened later while Agent-Native runs. Any
// failure leaves draw.io's own click-to-synchronize.
export async function spawnDrawio(file: string, args: readonly string[], env: NodeJS.ProcessEnv) {
  const { child: fds, pipe } = await openChannels();
  const child = NodeChildProcess.spawn(file, [...args, "--remote-debugging-pipe"], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", ...fds],
    env,
  });
  child.unref();
  for (const fd of fds) NodeFS.closeSync(fd);
  let busy = false;
  let ended = false;
  const close = () => {
    for (const fd of [pipe.write, pipe.read]) NodeFS.closeSync(fd);
  };
  const sweep = async () => {
    if (busy || ended) return;
    busy = true;
    await install(pipe).catch(() => undefined);
    busy = false;
    if (ended) close();
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- Plain Electron main code with no Effect runtime; cleared when draw.io exits.
  const timer = setInterval(() => void sweep(), 2_000);
  timer.unref();
  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    if (!busy) close();
  };
  child.once("exit", end);
  child.once("error", end);
  return child;
}
