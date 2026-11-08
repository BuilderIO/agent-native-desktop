import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import { createBuilderAuthLauncherStream } from "./BuilderAuthLauncherStream.ts";
for (const event of ["end", "close", "error"] as const) {
  NodeTest.test(`explicit close frees both owned sockets once after transport ${event}`, () => {
    const sockets: Array<NodeEvents.EventEmitter & { destroys: number }> = [];
    const launcher = createBuilderAuthLauncherStream({
      readFd: 8,
      writeFd: 9,
      createSocket() {
        const socket = Object.assign(new NodeEvents.EventEmitter(), {
          destroys: 0,
          setEncoding() {},
          write() {
            return true;
          },
          destroy() {
            this.destroys++;
          },
        });
        sockets.push(socket);
        return socket;
      },
    });
    let notifications = 0;
    launcher.stream.onClose!(() => {
      notifications++;
    });
    sockets[0]!.emit(event, new Error("closed"));
    NodeAssert.equal(notifications, 1);
    NodeAssert.equal(launcher.stream.isClosed!(), true);
    launcher.close();
    launcher.close();
    NodeAssert.deepEqual(
      sockets.map((socket) => socket.destroys),
      [1, 1],
    );
    for (const socket of sockets) {
      for (const name of ["data", "end", "close", "error"])
        NodeAssert.equal(socket.listenerCount(name), 0);
    }
    NodeAssert.equal(notifications, 1);
  });
}
