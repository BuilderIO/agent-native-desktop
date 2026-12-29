// oxlint-disable effecttsgo/node-builtin-import -- A disposable library, synthetic one-pixel PNG and local Docker engine.
// oxlint-disable effecttsgo/global-fetch -- All requests use the test's gated loopback origin.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createImmichApp } from "./ImmichApp.ts";
import { immichCompose, localImmichDocker } from "./ImmichRuntime.ts";

const enabled = process.env.IMMICH_DOCKER_E2E === "1";

// Opt in with IMMICH_DOCKER_E2E=1 and --testTimeout=1200000 for image pulls and server restarts.
it.skipIf(!enabled)(
  "uploads, opens and adds a generated PNG to an album, then reopens it after removal",
  async () => {
    await using temp = await NodeFSP.mkdtempDisposable("/tmp/immich-e2e-");
    const app = createImmichApp(temp.path);
    const signal = AbortSignal.timeout(1_140_000);
    await app.install(signal);
    const library = await NodeFSP.readFile(NodePath.join(temp.path, "library-id"), "utf8");
    const names = Object.values(immichCompose(library).volumes).map((volume) => volume.name);
    const engine = await localImmichDocker(NodePath.join(temp.path, "cleanup"));
    const list = async () =>
      (await engine.run(["volume", "ls", "-q", "--filter", "name=^" + library + "-"]))
        .split("\n")
        .filter(Boolean);
    expect(await list()).toEqual([library + "-models"]);
    const account = { email: "immich-test@example.com", password: NodeCrypto.randomUUID() };
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    let albumId = "";
    let assetId = "";
    try {
      for (const phase of ["create", "reopen", "reinstall"]) {
        if (phase === "reinstall") {
          await app.remove();
          // Uninstall drops the downloaded models and keeps the library.
          expect((await list()).sort()).toEqual(
            names.filter((name) => !name.endsWith("-models")).toSorted(),
          );
          await app.install(signal);
        }
        const first = phase === "create";
        const session = await app.start(signal);
        try {
          const headers = session.guest.headers;
          const api = session.origin + "/api";
          const post = (path: string, body: unknown, cookie?: string) =>
            fetch(api + path, {
              method: "POST",
              headers: {
                ...headers,
                "content-type": "application/json",
                ...(cookie ? { cookie } : {}),
              },
              body: JSON.stringify(body),
              redirect: "error",
              signal,
            });
          const page = await fetch(session.url, {
            headers: { ...headers, accept: "text/html" },
            signal,
          });
          expect(await page.text()).toContain('id="stencil"');
          expect((await fetch(api + "/albums", { headers, signal })).status).toBe(401);
          if (first) {
            const signup = await post("/auth/admin-sign-up", { ...account, name: "Immich test" });
            expect(signup.ok).toBe(true);
            await signup.body?.cancel();
          }
          const login = await post("/auth/login", account);
          expect(login.ok).toBe(true);
          const cookie = login.headers
            .getSetCookie()
            .map((value) => value.split(";")[0])
            .join("; ");
          await login.body?.cancel();
          const authenticated = { ...headers, cookie };
          if (first) {
            const form = new FormData();
            form.set("assetData", new Blob([png], { type: "image/png" }), "pixel.png");
            form.set("fileCreatedAt", "2026-01-01T00:00:00.000Z");
            form.set("fileModifiedAt", "2026-01-01T00:00:00.000Z");
            const upload = await fetch(api + "/assets", {
              method: "POST",
              headers: authenticated,
              body: form,
              signal,
              redirect: "error",
            });
            expect(upload.ok).toBe(true);
            assetId = (await upload.json()).id;
            const album = await post(
              "/albums",
              { albumName: "Pixels", assetIds: [assetId] },
              cookie,
            );
            expect(album.ok).toBe(true);
            albumId = (await album.json()).id;
          }
          const albums = await fetch(api + "/albums?assetId=" + assetId, {
            headers: authenticated,
            signal,
          });
          expect(await albums.json()).toMatchObject([
            { id: albumId, albumName: "Pixels", assetCount: 1 },
          ]);
          const media = await fetch(api + "/assets/" + assetId + "/original", {
            headers: authenticated,
            signal,
          });
          expect(Buffer.from(await media.arrayBuffer())).toEqual(png);
          const logout = await post("/auth/logout", {}, cookie);
          expect(logout.ok).toBe(true);
          await logout.body?.cancel();
          expect((await fetch(api + "/albums", { headers: authenticated, signal })).status).toBe(
            401,
          );
        } finally {
          await session.stop();
        }
      }
    } finally {
      const owned = await engine.run([
        "volume",
        "ls",
        "-q",
        "--filter",
        "label=com.agent-native.immich.library=" + library,
      ]);
      const cleanup = names.filter((name) => owned.split("\n").includes(name));
      if (cleanup.length) await engine.run(["volume", "rm", ...cleanup]);
    }
  },
);
