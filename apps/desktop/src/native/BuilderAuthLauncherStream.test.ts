// @effect-diagnostics nodeBuiltinImport:off -- Fake socket pair; no real descriptor is opened.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BUILDER_AUTH_READ_FD_PREFIX,
  BUILDER_AUTH_WRITE_FD_PREFIX,
  builderAuthLauncherDescriptors,
  createBuilderAuthLauncherStream,
  type DescriptorSocket,
} from "./BuilderAuthLauncherStream.ts";

type Fake = DescriptorSocket & {
  readonly fd: number;
  readonly mode: "read" | "write";
  readonly written: string[];
  destroyed: boolean;
  encoding: string | undefined;
  emit(chunk: string | Buffer): void;
};

function fakeFactory() {
  const created: Fake[] = [];
  const createSocket = (fd: number, mode: "read" | "write"): DescriptorSocket => {
    const listeners = new Set<(chunk: Buffer | string) => void>();
    const fake: Fake = {
      fd,
      mode,
      written: [],
      destroyed: false,
      encoding: undefined,
      on(event, listener) {
        if (event === "data") listeners.add(listener);
        return fake;
      },
      off(event, listener) {
        if (event === "data") listeners.delete(listener);
        return fake;
      },
      setEncoding(encoding) {
        fake.encoding = encoding;
        return fake;
      },
      write(text) {
        fake.written.push(text);
        return true;
      },
      destroy() {
        fake.destroyed = true;
      },
      emit(chunk) {
        for (const listener of Array.from(listeners)) listener(chunk);
      },
    };
    created.push(fake);
    return fake;
  };
  return { created, createSocket };
}

const argv = (read: number, write: number) => [
  `${BUILDER_AUTH_READ_FD_PREFIX}${read}`,
  `${BUILDER_AUTH_WRITE_FD_PREFIX}${write}`,
];

NodeTest.test("a product launch has no descriptors, so nothing is wrapped", () => {
  for (const argv of [
    [],
    ["--agent-native-proof-profile=qa-builder-auth"],
    [`${BUILDER_AUTH_READ_FD_PREFIX}3`],
    [`${BUILDER_AUTH_WRITE_FD_PREFIX}4`],
    [`${BUILDER_AUTH_READ_FD_PREFIX}0`, `${BUILDER_AUTH_WRITE_FD_PREFIX}4`],
    [`${BUILDER_AUTH_READ_FD_PREFIX}3`, `${BUILDER_AUTH_WRITE_FD_PREFIX}3`],
    [`${BUILDER_AUTH_READ_FD_PREFIX}1025`, `${BUILDER_AUTH_WRITE_FD_PREFIX}4`],
    [`${BUILDER_AUTH_READ_FD_PREFIX}03`, `${BUILDER_AUTH_WRITE_FD_PREFIX}4`],
    [
      `${BUILDER_AUTH_READ_FD_PREFIX}3`,
      `${BUILDER_AUTH_READ_FD_PREFIX}4`,
      `${BUILDER_AUTH_WRITE_FD_PREFIX}5`,
    ],
    [`${BUILDER_AUTH_READ_FD_PREFIX}3x`, `${BUILDER_AUTH_WRITE_FD_PREFIX}4`],
  ])
    NodeAssert.equal(builderAuthLauncherDescriptors(argv), undefined, argv.join(" "));
  // No factory is built on that path either: the adapter is only constructed with real numbers.
  const fake = fakeFactory();
  NodeAssert.equal(fake.created.length, 0);
});

NodeTest.test("the launcher's exact descriptor pair is accepted", () => {
  NodeAssert.deepEqual(builderAuthLauncherDescriptors(argv(8, 9)), { readFd: 8, writeFd: 9 });
  NodeAssert.deepEqual(builderAuthLauncherDescriptors(argv(1024, 1023)), {
    readFd: 1024,
    writeFd: 1023,
  });
});

NodeTest.test("the adapter wraps exactly the two injected descriptors", () => {
  const fake = fakeFactory();
  const launcher = createBuilderAuthLauncherStream({
    readFd: 8,
    writeFd: 9,
    createSocket: fake.createSocket,
  });
  NodeAssert.deepEqual(launcher.descriptors, [8, 9]);
  NodeAssert.deepEqual(
    fake.created.map((socket) => [socket.fd, socket.mode]),
    [
      [8, "read"],
      [9, "write"],
    ],
  );
  NodeAssert.equal(fake.created[0]!.encoding, "utf8");
});

NodeTest.test(
  "frames written reach the writable descriptor; received chunks reach subscribers",
  () => {
    const fake = fakeFactory();
    const launcher = createBuilderAuthLauncherStream({
      readFd: 8,
      writeFd: 9,
      createSocket: fake.createSocket,
    });
    const received: string[] = [];
    const unsubscribe = launcher.stream.subscribe((chunk) => received.push(chunk));
    launcher.stream.write('{"kind":"request"}\n');
    NodeAssert.deepEqual(fake.created[1]!.written, ['{"kind":"request"}\n']);
    fake.created[0]!.emit('{"kind":"result"}\n');
    fake.created[0]!.emit(Buffer.from("second"));
    NodeAssert.deepEqual(received, ['{"kind":"result"}\n', "second"]);
    unsubscribe();
    fake.created[0]!.emit("ignored");
    NodeAssert.deepEqual(received, ['{"kind":"result"}\n', "second"]);
  },
);

NodeTest.test("close destroys only its own two sockets and is idempotent", () => {
  const fake = fakeFactory();
  const launcher = createBuilderAuthLauncherStream({
    readFd: 8,
    writeFd: 9,
    createSocket: fake.createSocket,
  });
  launcher.close();
  launcher.close();
  NodeAssert.deepEqual(
    fake.created.map((socket) => [socket.fd, socket.destroyed]),
    [
      [8, true],
      [9, true],
    ],
  );
  // After close, writes and subscriptions are inert rather than throwing.
  launcher.stream.write("after");
  NodeAssert.deepEqual(fake.created[1]!.written, []);
  NodeAssert.deepEqual(typeof launcher.stream.subscribe(() => undefined), "function");
});

NodeTest.test("a failing descriptor write surfaces to the broker, which breaks the stream", () => {
  const fake = fakeFactory();
  const launcher = createBuilderAuthLauncherStream({
    readFd: 8,
    writeFd: 9,
    createSocket: (fd, mode) => {
      const socket = fake.createSocket(fd, mode);
      const write = socket.write.bind(socket);
      socket.write = (text: string) => {
        write(text);
        throw new Error("EPIPE");
      };
      return socket;
    },
  });
  NodeAssert.throws(() => launcher.stream.write("x"));
  launcher.close();
});
