import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES,
  LOCAL_NATIVE_SOCKET_SUFFIX,
  localNativeSocketParent,
} from "./socketPath.ts";

const deep = `${"/Users/someone-" + "x".repeat(40)}/Library/Application Support/agent-native-desktop/tmp`;

NodeTest.test("the bridge socket stays inside the unix path limit", () => {
  NodeAssert.ok(deep.length > LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES);
  // The profile's own temporary folder wins while the socket still fits in it.
  NodeAssert.equal(
    localNativeSocketParent("/var/folders/ab/T", "/private/tmp"),
    "/var/folders/ab/T",
  );
  // A deep one is skipped rather than handed to listen(), which answers EINVAL and kills bootstrap.
  NodeAssert.equal(localNativeSocketParent(deep, "/private/tmp"), "/private/tmp");
  NodeAssert.ok(
    Buffer.byteLength("/private/tmp" + LOCAL_NATIVE_SOCKET_SUFFIX) <=
      LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES,
  );
});

NodeTest.test("no room at all is named, not discovered inside listen()", () => {
  const tooDeep = "/" + "y".repeat(LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES);
  NodeAssert.throws(
    () => localNativeSocketParent(tooDeep, tooDeep),
    /cannot start: neither .* leaves room for a \d+-byte socket path/,
  );
});

NodeTest.test("the folder it chooses can really hold the socket", async () => {
  const chosen = localNativeSocketParent(deep, "/private/tmp");
  const directory = await NodeFSP.mkdtemp(NodePath.join(chosen, "an-native-"));
  try {
    const socket = NodePath.join(directory, "bridge.sock");
    NodeAssert.ok(Buffer.byteLength(socket) <= LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
