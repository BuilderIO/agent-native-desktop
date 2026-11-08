// @effect-diagnostics nodeBuiltinImport:off -- This host adapter owns local files, subprocesses, and Electron protocol callbacks outside Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { clientForkLocalPath, createClientForkHandler } from "./protocol.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((item) => NodeFSP.rm(item, { recursive: true, force: true })),
  );
});

describe("client fork interception", () => {
  it("keeps APIs, auth, data requests, foreign origins and POSTs on the server", () => {
    for (const pathname of [
      "/_agent-native/actions/write",
      "/oauth/callback",
      "/sign-in",
      "/inbox.data",
      "/__manifest",
    ]) {
      expect(
        clientForkLocalPath(
          new Request(`https://app.example${pathname}`, {
            headers: { "sec-fetch-dest": "document" },
          }),
          "https://app.example",
        ),
      ).toBeNull();
    }
    expect(
      clientForkLocalPath(new Request("https://other.example/assets/a.js"), "https://app.example"),
    ).toBeNull();
    expect(
      clientForkLocalPath(
        new Request("https://app.example/inbox", {
          method: "POST",
          body: "data",
        }),
        "https://app.example",
      ),
    ).toBeNull();
  });
  it("handles mounted assets and document deep links", () => {
    expect(
      clientForkLocalPath(
        new Request("https://app.example/mail/assets/a.js"),
        "https://app.example/mail",
      ),
    ).toBe("assets/a.js");
    expect(
      clientForkLocalPath(
        new Request("https://app.example/mail/inbox/thread", {
          headers: { "sec-fetch-dest": "document" },
        }),
        "https://app.example/mail",
      ),
    ).toBe("index.html");
    expect(
      clientForkLocalPath(
        new Request("https://app.example/calendar/assets/a.js"),
        "https://app.example/mail",
      ),
    ).toBeNull();
  });
  it("serves an actual build and rejects symlinks escaping its root", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "client-fork-"));
    directories.push(root);
    await NodeFSP.mkdir(NodePath.join(root, "assets"));
    await NodeFSP.writeFile(NodePath.join(root, "index.html"), "custom client");
    await NodeFSP.writeFile(NodePath.join(root, "outside.txt"), "outside");
    const build = NodePath.join(root, "build");
    await NodeFSP.mkdir(NodePath.join(build, "assets"), { recursive: true });
    await NodeFSP.copyFile(NodePath.join(root, "index.html"), NodePath.join(build, "index.html"));
    await NodeFSP.symlink(
      NodePath.join(root, "outside.txt"),
      NodePath.join(build, "assets", "escape.js"),
    );
    const state = {
      enabled: true,
      buildPath: build,
      previousBuildPath: null as string | null,
    };
    const previous = NodePath.join(root, "previous");
    await NodeFSP.mkdir(NodePath.join(previous, "assets"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(previous, "assets", "old-hash.js"), "old chunk");
    state.previousBuildPath = previous;
    const fail = vi.fn();
    const handle = createClientForkHandler({
      origin: "https://app.example",
      status: () => state,
      fail,
    });
    const action = new Request("https://app.example/_agent-native/actions/write", {
      method: "POST",
      body: "preserved action input",
    });
    expect(await handle(action)).toBeNull();
    expect(await action.text()).toBe("preserved action input");
    const document = await handle(
      new Request("https://app.example/inbox", {
        headers: { "sec-fetch-dest": "document" },
      }),
    );
    expect(await document?.text()).toBe("custom client");
    expect(document?.headers.get("cache-control")).toBe("no-store");
    expect(
      await (await handle(new Request("https://app.example/assets/old-hash.js")))?.text(),
    ).toBe("old chunk");
    expect(fail).not.toHaveBeenCalled();
    expect(await handle(new Request("https://app.example/assets/escape.js"))).toBeNull();
    expect(fail).toHaveBeenCalledOnce();
  });
});
