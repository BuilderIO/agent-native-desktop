// @effect-diagnostics nodeBuiltinImport:off -- Reads the reviewed bytes; no process or network.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeTest from "node:test";

import {
  BACKGROUND_AUTH_ROUTE_REFUSED as SHARED_REFUSED,
  parseBuilderCliAuthMint as parseWithShared,
} from "../../../../packages/shared/src/builderAuthMint.ts";
import {
  BACKGROUND_AUTH_ROUTE_REFUSED as SERVER_REFUSED,
  parseBuilderCliAuthMint as parseWithServer,
} from "../../../../apps/server/src/builderGateway/backgroundAuthRoute.ts";

/**
 * Mapping record: the desktop validates with the shared module because it cannot import the server
 * package. The server module is the reviewed reference (source-v2). This test fails the moment the
 * two disagree, so the duplication cannot drift silently.
 */
const REVIEWED_SERVER_SHA256 = "47d990b5b8155bd84cecaaf51da26c39a682d0ac27023ace0c3e13a083a4693c";

const CALLBACK = "http://127.0.0.1:43210/builder/callback/abcDEF_123-xyz";
const build = () => {
  const callback = new URL(CALLBACK);
  const url = new URL("/cli-auth", "https://builder.io");
  for (const [name, value] of Object.entries({
    response_type: "code",
    host: "agent-native-browser",
    client_id: "Agent-Native Browser",
    redirect_url: callback.href,
    preview_url: callback.origin,
    cli: "true",
    framework: "agent-native",
  }))
    url.searchParams.set(name, value);
  return url.href;
};

const outcome = (
  parse: (a: unknown, b: unknown) => unknown,
  authUrl: unknown,
  callback: unknown,
) => {
  try {
    return { ok: true as const, value: parse(authUrl, callback) };
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : "?" };
  }
};

NodeTest.test("the shared parser is behaviourally identical to the reviewed server parser", () => {
  const minted = build();
  const valid = new URL(minted);
  const duplicated = new URL(minted);
  duplicated.searchParams.append("host", "agent-native-browser");
  const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ["valid mint", minted, CALLBACK],
    [
      "foreign origin",
      minted.replace("https://builder.io", "https://builder.example.test"),
      CALLBACK,
    ],
    ["foreign path", minted.replace("/cli-auth", "/cli-auth/x"), CALLBACK],
    ["http scheme", minted.replace("https://builder.io", "http://builder.io"), CALLBACK],
    ["credentials", minted.replace("https://builder.io", "https://u:p@builder.io"), CALLBACK],
    ["fragment", `${minted}#x`, CALLBACK],
    ["extra field", `${minted}&extra=1`, CALLBACK],
    ["duplicated field", duplicated.href, CALLBACK],
    ["missing field", valid.href.replace(/[?&]cli=true/, ""), CALLBACK],
    ["another callback", minted, "http://127.0.0.1:43210/builder/callback/other"],
    ["callback query", minted, `${CALLBACK}?state=1`],
    ["callback hostname", minted, "http://localhost:43210/builder/callback/abc"],
    ["callback on https", minted, "https://127.0.0.1:43210/builder/callback/abc"],
    ["callback credentials", minted, "http://u:p@127.0.0.1:43210/builder/callback/abc"],
    ["empty", "", ""],
    ["non-string", 7, CALLBACK],
    ["undefined", undefined, undefined],
  ];
  for (const [name, authUrl, callback] of cases) {
    const shared = outcome(parseWithShared as never, authUrl, callback);
    const server = outcome(parseWithServer as never, authUrl, callback);
    NodeAssert.deepEqual(shared, server, name);
  }
  NodeAssert.equal(SHARED_REFUSED, SERVER_REFUSED);
});

NodeTest.test("both parsers answer the same opaque refusal code", () => {
  for (const parse of [parseWithShared, parseWithServer]) {
    let caught: unknown;
    try {
      parse("https://builder.example.test/cli-auth", CALLBACK);
    } catch (error) {
      caught = error;
    }
    NodeAssert.ok(caught instanceof Error);
    NodeAssert.equal(caught.message, SERVER_REFUSED);
    NodeAssert.equal(caught.message.includes("builder"), false);
  }
});

NodeTest.test("the reference parser bytes are still the reviewed ones", async () => {
  const source = await NodeFSP.readFile(
    new URL("../../../../packages/shared/src/builderAuthMint.ts", import.meta.url),
  );
  NodeAssert.equal(
    NodeCrypto.createHash("sha256").update(source).digest("hex"),
    REVIEWED_SERVER_SHA256,
  );
});
