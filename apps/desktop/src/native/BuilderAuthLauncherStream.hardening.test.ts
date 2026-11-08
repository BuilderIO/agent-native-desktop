// @effect-diagnostics nodeBuiltinImport:off -- Fake descriptor sockets; no fd is opened or read.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BUILDER_AUTH_READ_FD_PREFIX,
  BUILDER_AUTH_WRITE_FD_PREFIX,
  builderAuthLauncherDescriptors,
  createBuilderAuthLauncherStream,
  type DescriptorSocket,
} from "./BuilderAuthLauncherStream.ts";

type Event = "data" | "close" | "end" | "error";
type Fake = {
  readonly fd: number;
  readonly mode: "read" | "write";
  readonly written: string[];
  destroyed: boolean;
  emit(event: Event, payload?: unknown): void;
  socket: DescriptorSocket;
};

function factory(plan: { failOn?: number } = {}) {
  const created: Fake[] = [];
  const createSocket = (fd: number, mode: "read" | "write"): DescriptorSocket => {
    if (plan.failOn !== undefined && fd === plan.failOn) throw new Error("EBADF");
    const handlers = new Map<Event, Set<(payload?: unknown) => void>>();
    const on = (event: Event, listener: (...args: never[]) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(listener as never);
      handlers.set(event, set);
      return undefined;
    };
    const off = (event: Event, listener: (...args: never[]) => void) => {
      handlers.get(event)?.delete(listener as never);
      return undefined;
    };
    const fake: Fake = {
      fd,
      mode,
      written: [],
      destroyed: false,
      emit(event, payload) {
        for (const listener of Array.from(handlers.get(event) ?? []))
          (listener as (value?: unknown) => void)(payload);
      },
      socket: {
        on: on as never,
        off: off as never,
        setEncoding() {
          return undefined;
        },
        write(text) {
          fake.written.push(text);
          return true;
        },
        destroy() {
          fake.destroyed = true;
        },
      },
    };
    created.push(fake);
    return fake.socket;
  };
  return { created, createSocket };
}

const argv = (read: number, write: number) => [
  `${BUILDER_AUTH_READ_FD_PREFIX}${read}`,
  `${BUILDER_AUTH_WRITE_FD_PREFIX}${write}`,
];

NodeTest.test("protected stdio descriptors are refused by the parser and never wrapped", () => {
  for (const fd of [0, 1, 2]) {
    for (const pair of [argv(fd, 9), argv(8, fd), argv(fd, fd)])
      NodeAssert.equal(builderAuthLauncherDescriptors(pair), undefined, pair.join(" "));
  }
  const fake = factory();
  for (const [readFd, writeFd] of [
    [0, 9],
    [1, 9],
    [2, 9],
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 8],
    [2, 3],
  ] as const)
    NodeAssert.throws(
      () => createBuilderAuthLauncherStream({ readFd, writeFd, createSocket: fake.createSocket }),
      (error: Error) => error.message === "QA_BACKGROUND_AUTH_DESCRIPTOR_REFUSED",
    );
  NodeAssert.deepEqual(fake.created, [], "a protected descriptor was wrapped");
});

NodeTest.test("a partial constructor failure closes only the socket it already wrapped", () => {
  const fake = factory({ failOn: 9 });
  NodeAssert.throws(
    () =>
      createBuilderAuthLauncherStream({
        readFd: 8,
        writeFd: 9,
        createSocket: fake.createSocket,
      }),
    (error: Error) => error.message === "QA_BACKGROUND_AUTH_DESCRIPTOR_REFUSED",
  );
  NodeAssert.deepEqual(
    fake.created.map((socket) => [socket.fd, socket.destroyed]),
    [[8, true]],
  );
});

NodeTest.test("a failure on the first socket wraps nothing and closes nothing", () => {
  const fake = factory({ failOn: 8 });
  NodeAssert.throws(
    () =>
      createBuilderAuthLauncherStream({
        readFd: 8,
        writeFd: 9,
        createSocket: fake.createSocket,
      }),
    (error: Error) => error.message === "QA_BACKGROUND_AUTH_DESCRIPTOR_REFUSED",
  );
  NodeAssert.deepEqual(fake.created, []);
});

NodeTest.test("descriptor end/close/error reach the broker and never become unhandled", () => {
  for (const event of ["end", "close", "error"] as const) {
    const fake = factory();
    const launcher = createBuilderAuthLauncherStream({
      readFd: 8,
      writeFd: 9,
      createSocket: fake.createSocket,
    });
    let closedNotifications = 0;
    launcher.stream.onClose?.(() => {
      closedNotifications += 1;
    });
    NodeAssert.equal(launcher.stream.isClosed?.(), false);
    // No throw and no unhandled rejection: the adapter absorbs the event.
    fake.created[0]!.emit(event, new Error("EPIPE"));
    NodeAssert.equal(launcher.stream.isClosed?.(), true);
    NodeAssert.equal(closedNotifications, 1);
    // Writes and subscriptions are inert afterwards.
    launcher.stream.write("after");
    NodeAssert.deepEqual(fake.created[1]!.written, []);
    NodeAssert.deepEqual(typeof launcher.stream.subscribe(() => undefined), "function");
    launcher.close();
  }
});

NodeTest.test("an already-closed transport notifies onClose immediately", () => {
  const fake = factory();
  const launcher = createBuilderAuthLauncherStream({
    readFd: 8,
    writeFd: 9,
    createSocket: fake.createSocket,
  });
  launcher.close();
  let notified = 0;
  const unsubscribe = launcher.stream.onClose?.(() => {
    notified += 1;
  });
  NodeAssert.equal(notified, 1);
  unsubscribe?.();
  NodeAssert.equal(launcher.stream.isClosed?.(), true);
  NodeAssert.deepEqual(
    fake.created.map((socket) => [socket.fd, socket.destroyed]),
    [
      [8, true],
      [9, true],
    ],
  );
});
